import { useQueryClient } from '@tanstack/react-query';
import { emit } from '@tauri-apps/api/event';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api/client';
import type { CaptureCreateResponse } from '@/lib/api/types';
import { prewarmMicrophone, recordAudio, SHORT_RECORDING_MESSAGE } from '@/lib/utils/recordAudio';

type Status =
  | { phase: 'hidden' | 'starting' }
  | { phase: 'recording' | 'stopping'; startedAt: number }
  | { phase: 'transcribing' | 'completed' | 'rest'; elapsedMs: number }
  | { phase: 'error'; message: string };

export function useCaptureRecordingSession({
  onCaptureCreated,
  onFinalText,
}: {
  // Main window shares its cache directly. The floating window notifies it via Tauri.
  onCaptureCreated?: () => void;
  onFinalText: (capture: CaptureCreateResponse) => void;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>({ phase: 'hidden' });
  const current = useRef(status);
  const callbacks = useRef({ onCaptureCreated, onFinalText });
  callbacks.current = { onCaptureCreated, onFinalText };
  const recording = useRef<ReturnType<typeof recordAudio>>();
  const timer = useRef<number>();
  const prewarmed = useRef(false);

  function transition(next: Status) {
    window.clearTimeout(timer.current);
    current.current = next;
    setStatus(next);
  }

  function showError(message: string) {
    transition({ phase: 'error', message });
    timer.current = window.setTimeout(
      () => transition({ phase: 'hidden' }),
      message === SHORT_RECORDING_MESSAGE ? 2000 : 6000,
    );
  }

  async function transcribe(blob: Blob, elapsedMs: number) {
    recording.current = undefined;
    const active: Status = { phase: 'transcribing', elapsedMs };
    transition(active);

    let capture: CaptureCreateResponse;
    try {
      const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('webm') ? 'webm' : 'bin';
      const file = new File([blob], `dictation-${Date.now()}.${ext}`, { type: blob.type });
      capture = await apiClient.createCapture(file);
    } catch (error) {
      if (current.current !== active) return;
      const message = error instanceof Error ? error.message : '';
      // Keep short or corrupt fallback recordings out of the raw decode error UI.
      showError(/could not decode|empty or corrupt/i.test(message)
        ? SHORT_RECORDING_MESSAGE
        : message || 'Upload failed');
      return;
    }

    // Escape abandons delivery. The server still finishes and saves the history row.
    if (callbacks.current.onCaptureCreated) {
      callbacks.current.onCaptureCreated();
      void queryClient.invalidateQueries({ queryKey: ['captures'] });
      void queryClient.invalidateQueries({ queryKey: ['model-status'] });
    } else {
      void emit('capture:created').catch(() => {});
    }
    if (current.current !== active) return;
    transition({ phase: 'completed', elapsedMs });
    timer.current = window.setTimeout(() => {
      transition({ phase: 'rest', elapsedMs });
      timer.current = window.setTimeout(() => transition({ phase: 'hidden' }), 900);
    }, 2000);
    if (capture.transcript_raw) callbacks.current.onFinalText(capture);
  }

  function markStopping() {
    const active = current.current;
    if (active.phase === 'recording') transition({ ...active, phase: 'stopping' });
  }

  function startRecording() {
    if (['starting', 'recording', 'stopping', 'transcribing'].includes(current.current.phase)) return false;
    transition({ phase: 'starting' });
    recording.current = recordAudio({
      onLive: (startedAt) => transition({ phase: 'recording', startedAt }),
      onStopped: markStopping,
      onComplete: transcribe,
      onError: (message) => {
        recording.current = undefined;
        showError(message);
      },
    });
    return true;
  }

  function stopRecording() {
    markStopping();
    recording.current?.stop();
  }

  useEffect(() => () => {
    recording.current?.dispose();
    recording.current = undefined;
    window.clearTimeout(timer.current);
    current.current = { phase: 'hidden' };
  }, []);

  return {
    status,
    prewarmMic() {
      if (prewarmed.current) return;
      prewarmed.current = true;
      void prewarmMicrophone().catch(() => { prewarmed.current = false; });
    },
    isRecording() {
      return current.current.phase === 'starting' || current.current.phase === 'recording';
    },
    startRecording,
    stopRecording,
    toggleRecording() {
      if (current.current.phase === 'recording' || current.current.phase === 'starting') {
        stopRecording();
      } else {
        startRecording();
      }
    },
    cancelCapture() {
      if (current.current.phase === 'transcribing') transition({ phase: 'hidden' });
    },
    dismissError() {
      if (current.current.phase === 'error') transition({ phase: 'hidden' });
    },
  };
}
