import { expect, test } from 'bun:test';
import { createShortcutHandler } from './DictateWindow';

function recorder() {
  let phase: 'idle' | 'recording' | 'busy' = 'idle';
  let stops = 0;
  const targets: number[] = [];
  const shortcut = createShortcutHandler({
    isRecording: () => phase === 'recording',
    startRecording() {
      if (phase !== 'idle') return false;
      phase = 'recording';
      return true;
    },
    stopRecording() {
      if (phase === 'recording') {
        stops++;
        phase = 'busy';
      }
    },
  }, (focus) => { if (focus) targets.push(focus.pid); });
  return {
    shortcut,
    targets,
    get stops() { return stops; },
    setPhase(next: typeof phase) { phase = next; },
  };
}

const focus = (pid: number) => ({ pid, bundle_id: null });

test('a toggle upgrades the held recording without changing its original focus', () => {
  const capture = recorder();
  capture.shortcut('hold', focus(1));
  capture.shortcut('toggle', focus(2));
  capture.shortcut('release');
  expect(capture.targets).toEqual([1]);
  expect(capture.stops).toBe(0);

  capture.shortcut('hold', focus(3));
  capture.shortcut('toggle', focus(4));
  capture.shortcut('release');
  expect(capture.targets).toEqual([1]);
  expect(capture.stops).toBe(1);

  capture.setPhase('idle');
  capture.shortcut('hold', focus(5));
  capture.shortcut('release');
  expect(capture.targets).toEqual([1, 5]);
  expect(capture.stops).toBe(2);
});

test('manual stop, rejected start and recorder failure allow the next shortcut', () => {
  const capture = recorder();
  capture.shortcut('toggle', focus(1));
  capture.setPhase('busy');
  capture.shortcut('toggle', focus(2));
  capture.setPhase('idle');
  capture.shortcut('toggle', focus(3));
  capture.setPhase('idle');
  capture.shortcut('hold', focus(4));
  capture.shortcut('release');
  expect(capture.targets).toEqual([1, 3, 4]);
  expect(capture.stops).toBe(1);
});

test('a longer hold stops on release in both key orders and keeps its first focus', () => {
  const capture = recorder();
  // Toggle key first; pressing the other key completes the longer hold.
  capture.shortcut('toggle', focus(1));
  capture.shortcut('hold-active');
  expect(capture.stops).toBe(0);
  capture.shortcut('release');
  expect(capture.stops).toBe(1);

  // Other key first; the first complete chord is already the longer hold.
  capture.setPhase('idle');
  capture.shortcut('hold', focus(2));
  capture.shortcut('release');
  expect(capture.stops).toBe(2);
  expect(capture.targets).toEqual([1, 2]);
});

test('extending the toggle press that stopped recording never starts another', () => {
  const capture = recorder();
  capture.shortcut('toggle', focus(1));
  capture.shortcut('toggle', focus(2));
  capture.setPhase('idle');
  capture.shortcut('hold-active');
  capture.shortcut('release');
  expect(capture.targets).toEqual([1]);
  expect(capture.stops).toBe(1);
});
