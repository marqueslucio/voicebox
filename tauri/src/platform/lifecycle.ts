import { invoke } from '@tauri-apps/api/core';
import type { PlatformLifecycle } from '@/platform/types';

export const tauriLifecycle: PlatformLifecycle = {
  startServer: (remote = false, modelsDir) => invoke<string>('start_server', {
    remote,
    modelsDir: modelsDir ?? undefined,
  }),
};
