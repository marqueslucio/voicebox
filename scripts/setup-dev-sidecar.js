#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const binaries = new URL('../tauri/src-tauri/binaries/', import.meta.url);
mkdirSync(binaries, { recursive: true });
try {
  writeFileSync(
    fileURLToPath(new URL('voicebox-server-aarch64-apple-darwin', binaries)),
    "#!/bin/sh\necho 'Run bun run dev:server' >&2\nexit 1\n",
    { flag: 'wx', mode: 0o755 },
  );
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
