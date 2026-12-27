import { isTauri } from '@tauri-apps/api/core';
import { convertRecordingToWav } from './audio';

// CoreAudio's VoiceProcessingIO adds cold-start latency and ducks other apps.
const MIC_CONSTRAINTS = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
};
const MIN_RECORDING_MS = 500;
export const SHORT_RECORDING_MESSAGE = 'Recording too short, canceled';

function releaseMic(stream?: MediaStream) {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}

/** One-shot warm-up pays the TCC and driver startup costs before the first chord. */
export async function prewarmMicrophone() {
  releaseMic(await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS));
}

function probeAudioFlow(stream: MediaStream, onLive: () => void): () => void {
  let context: AudioContext | undefined;
  let poll: number | undefined;
  let timeout: number | undefined;
  let finished = false;

  function finish(live: boolean) {
    if (finished) return;
    finished = true;
    window.clearInterval(poll);
    window.clearTimeout(timeout);
    void context?.close().catch(() => {});
    if (live) onLive();
  }

  try {
    context = new AudioContext();
    const audio = context;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    poll = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      if (samples.some((value) => value !== 0)) finish(true);
    }, 16);
    // MediaRecorder.start only arms the encoder. Wait for samples, with a
    // fallback for muted input or a context suspended by autoplay policy.
    timeout = window.setTimeout(() => finish(true), 600);
    void audio.resume().then(() => {
      if (audio.state !== 'running') finish(true);
    }).catch(() => finish(true));
  } catch {
    finish(true);
  }

  return () => finish(false);
}

export function recordAudio({
  onLive,
  onStopped,
  onComplete,
  onError,
}: {
  onLive: (startedAt: number) => void;
  onStopped: () => void;
  onComplete: (blob: Blob, elapsedMs: number) => void;
  onError: (message: string) => void;
}) {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let cancelProbe: (() => void) | undefined;
  let startedAt: number | undefined;
  let stopping = false;
  let disposed = false;

  function release() {
    cancelProbe?.();
    releaseMic(stream);
    stream = undefined;
  }

  function stop() {
    stopping = true;
    cancelProbe?.();
    if (recorder?.state === 'recording') recorder.stop();
  }

  function dispose() {
    disposed = true;
    stop();
    release();
  }

  async function start() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        // Give the Tauri webview a moment to initialise its media API.
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (disposed) return;
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error(isTauri()
            ? 'Microphone access is not available. Please ensure:\n1. The app has microphone permissions in System Settings (macOS: System Settings > Privacy & Security > Microphone)\n2. You restart the app after granting permissions\n3. You are using Tauri v2 with a webview that supports getUserMedia'
            : 'Microphone access is not available. Please ensure you are using a secure context (HTTPS or localhost) and that your browser has microphone permissions enabled.');
        }
      }

      stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
      if (disposed) return release();

      const mimeType = 'audio/webm;codecs=opus';
      const media = new MediaRecorder(stream, MediaRecorder.isTypeSupported(mimeType) ? { mimeType } : undefined);
      recorder = media;
      const chunks: Blob[] = [];
      media.ondataavailable = ({ data }) => {
        if (data.size && !disposed) chunks.push(data);
      };
      media.onstart = () => {
        if (stopping) {
          stop(); // A quick chord release can arrive before getUserMedia resolves.
        } else if (stream) {
          cancelProbe = probeAudioFlow(stream, () => {
            startedAt = Date.now();
            onLive(startedAt);
          });
        }
      };
      media.onerror = (event) => {
        if (disposed) return;
        dispose();
        console.error('MediaRecorder error:', event);
        onError('Recording error occurred');
      };
      media.onstop = async () => {
        const elapsedMs = startedAt === undefined ? 0 : Date.now() - startedAt;
        release(); // Drop the input and macOS mic indicator before WAV conversion.
        if (disposed) return;
        onStopped();
        if (!chunks.length || elapsedMs < MIN_RECORDING_MS) {
          onError(SHORT_RECORDING_MESSAGE);
          return;
        }

        const original = new Blob(chunks, { type: media.mimeType || 'audio/webm' });
        let blob = original;
        try {
          blob = await convertRecordingToWav(original);
        } catch (error) {
          console.error('Error converting audio to WAV:', error);
        }
        if (!disposed) onComplete(blob, elapsedMs);
      };
      // WebKit can drop the WebM header when started with a timeslice.
      media.start();
    } catch (error) {
      if (disposed) return;
      dispose();
      onError(error instanceof Error ? error.message : 'Failed to access microphone. Please check permissions.');
    }
  }

  // Defer startup so error callbacks always run after the caller owns the handle.
  queueMicrotask(() => { if (!disposed) void start(); });
  return { stop, dispose };
}
