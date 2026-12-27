import { invoke, isTauri } from '@tauri-apps/api/core';
import { readPreference } from '@/lib/preferences';

const fallback = `http://127.0.0.1:${import.meta.env.VITE_VOICEBOX_SERVER_PORT || '17495'}`;

export function getDefaultServerUrl() {
  const location = globalThis.window?.location;
  if (import.meta.env.PROD && location && /^https?:$/.test(location.protocol) && location.hostname !== 'tauri.localhost') {
    return location.origin;
  }
  return fallback;
}

export let serverUrl = getDefaultServerUrl();
export const needsServerStartup = isTauri() && import.meta.env.PROD;
let startup: Promise<void> | undefined;

// Share the startup request across React's development-mode remounts.
export function startServer() {
  startup ??= invoke<string>('start_server', {
    modelsDir: readPreference('voicebox-server', 'customModelsDir'),
  }).then((url) => { serverUrl = url; });
  return startup;
}
