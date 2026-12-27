import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';
import { CapturePill } from '@/components/CapturePill/CapturePill';
import type { FocusSnapshot } from '@/lib/api/types';
import { useCaptureRecordingSession } from '@/lib/hooks/useCaptureRecordingSession';

type Shortcut = 'hold' | 'hold-active' | 'toggle' | 'release' | 'stop';
type Recorder = Pick<ReturnType<typeof useCaptureRecordingSession>, 'isRecording' | 'startRecording' | 'stopRecording'>;

export function createShortcutHandler(recorder: Recorder, onStart: (focus: FocusSnapshot | null) => void) {
  let mode: 'hold' | 'toggle' | undefined;
  return (shortcut: Shortcut, focus: FocusSnapshot | null = null) => {
    if (shortcut === 'stop' || shortcut === 'release') {
      if (shortcut === 'stop' || mode === 'hold') {
        mode = undefined;
        recorder.stopRecording();
      }
    } else if (shortcut === 'hold-active') {
      if (mode === 'toggle' && recorder.isRecording()) mode = 'hold';
    } else if (recorder.isRecording()) {
      if (shortcut === 'toggle') {
        if (mode === 'toggle') {
          mode = undefined;
          recorder.stopRecording();
        } else {
          mode = 'toggle';
        }
      }
    } else {
      mode = undefined;
      if (recorder.startRecording()) {
        mode = shortcut;
        onStart(focus);
      }
    }
  };
}

export function DictateWindow() {
  // Focus is captured at chord start and consumed once, after transcription.
  const focus = useRef<FocusSnapshot | null>(null);
  const session = useCaptureRecordingSession({
    async onFinalText({ transcript_raw: text, allow_auto_paste: allowAutoPaste }) {
      const target = focus.current;
      focus.current = null;
      if (!text.trim()) return;
      try {
        await invoke('paste_final_text', { text, focus: target, allowAutoPaste });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/accessibility/i.test(message)) void emit('system:accessibility-missing').catch(() => {});
        void emit('capture:copy-error', message).catch(() => {});
        console.warn('[dictate] copy or paste failed:', error);
      }
    },
  });
  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => {
    const html = document.documentElement.style;
    const body = document.body.style;
    const previousHtml = html.background;
    const previousBody = body.background;
    html.background = 'transparent';
    body.background = 'transparent';
    sessionRef.current.prewarmMic();

    let active = true;
    const shortcut = createShortcutHandler(sessionRef.current, (target) => { focus.current = target; });
    type StartPayload = { focus: FocusSnapshot | null };
    const subscriptions = [
      listen<StartPayload>('dictate:start', ({ payload }) => {
        if (active) shortcut('hold', payload?.focus);
      }),
      listen<StartPayload>('dictate:toggle', ({ payload }) => {
        if (active) shortcut('toggle', payload?.focus);
      }),
      listen('dictate:hold-active', () => { if (active) shortcut('hold-active'); }),
      listen('dictate:release', () => { if (active) shortcut('release'); }),
      listen('dictate:stop', () => { if (active) shortcut('stop'); }),
      listen('dictate:cancel', () => { if (active) sessionRef.current.cancelCapture(); }),
    ];
    // Leave early failures handled even if the webview stays mounted.
    for (const subscription of subscriptions) void subscription.catch(console.warn);
    return () => {
      active = false;
      html.background = previousHtml;
      body.background = previousBody;
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => {});
    };
  }, []);

  const { status, dismissError, stopRecording } = session;
  const phase = status.phase;
  useEffect(() => {
    // Rust parks the transparent window off-screen and enables click-through.
    if (phase === 'hidden') void emit('dictate:hide').catch(() => {});
  }, [phase]);

  return (
    <div className="h-screen w-screen flex items-center justify-center px-3">
      {phase !== 'hidden' && (
        <CapturePill
          state={phase === 'stopping' ? 'recording' : phase}
          startedAt={phase === 'recording' ? status.startedAt : undefined}
          elapsedMs={'elapsedMs' in status ? status.elapsedMs : undefined}
          errorMessage={phase === 'error' ? status.message : undefined}
          onDismiss={dismissError}
          onStop={phase === 'recording' ? stopRecording : undefined}
        />
      )}
    </div>
  );
}
