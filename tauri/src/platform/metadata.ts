import { isTauri } from '@tauri-apps/api/core';
import type { PlatformMetadata } from '@/platform/types';

export const tauriMetadata: PlatformMetadata = {
  isTauri: isTauri(),
};
