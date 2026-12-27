import { expect, mock, test } from 'bun:test';
import { recordAudio, SHORT_RECORDING_MESSAGE } from './recordAudio';

class TestRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  onstart?: () => void;
  onstop?: () => void;

  start() {
    this.state = 'recording';
    queueMicrotask(() => this.onstart?.());
  }

  stop() {
    this.state = 'inactive';
    queueMicrotask(() => this.onstop?.());
  }
}

async function withPendingMicrophone(run: (acquire: () => void, stopTrack: ReturnType<typeof mock>) => Promise<void>) {
  const stopTrack = mock(() => {});
  const track = { stop: stopTrack };
  const mic = Promise.withResolvers<MediaStream>();
  const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const mediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => mic.promise },
  });
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: TestRecorder });
  try {
    await run(() => mic.resolve({ getTracks: () => [track] } as unknown as MediaStream), stopTrack);
  } finally {
    if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    if (mediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', mediaRecorder);
    else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  }
}

test('releasing a chord during mic acquisition ends the recording as a brief tap', async () => {
  await withPendingMicrophone(async (acquire, stopTrack) => {
    const error = Promise.withResolvers<string>();
    const recording = recordAudio({
      onLive: () => { throw new Error('brief tap was reported as live'); },
      onStopped: () => {},
      onComplete: () => { throw new Error('brief tap reached upload'); },
      onError: error.resolve,
    });
    await Promise.resolve();
    recording.stop();
    acquire();
    expect(await error.promise).toBe(SHORT_RECORDING_MESSAGE);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });
});

test('disposing while waiting for the microphone releases the late stream', async () => {
  await withPendingMicrophone(async (acquire, stopTrack) => {
    const unexpected = () => { throw new Error('disposed recording called the session'); };
    const recording = recordAudio({
      onLive: unexpected, onStopped: unexpected, onComplete: unexpected, onError: unexpected,
    });
    await Promise.resolve();
    recording.dispose();
    acquire();
    await Promise.resolve();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });
});
