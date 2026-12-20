import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import type { CaptureSettings } from '@/lib/api/types';

// Keep the global monitor aligned with saved chords and recording readiness.
export function useChordSync(
  settings: CaptureSettings | undefined,
  canRecord: boolean,
  onError: (message: string) => void,
) {
  const enabled = settings?.hotkey_enabled;
  const pushKeys = settings?.chord_push_to_talk_keys;
  const toggleKeys = settings?.chord_toggle_to_talk_keys;

  useEffect(() => {
    if (!isTauri() || enabled === undefined || !pushKeys || !toggleKeys) return;
    let ignore = false;
    const shouldArm = enabled && canRecord;
    const command = shouldArm ? 'enable_hotkey' : 'disable_hotkey';
    const args = shouldArm ? { pushToTalk: pushKeys, toggleToTalk: toggleKeys } : {};
    invoke(command, args).catch((err) => {
      if (!ignore) onError(String(err));
    });
    return () => { ignore = true; };
  }, [
    enabled,
    canRecord,
    onError,
    pushKeys?.join(','),
    toggleKeys?.join(','),
  ]);
}
