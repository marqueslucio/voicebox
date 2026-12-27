import { expect, test } from 'bun:test';
import { getDefaultServerUrl, serverUrl } from './api/server';
import { readPreference } from './preferences';

test('legacy server preferences preserve the model directory and ignore the remote URL', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => JSON.stringify({
        state: {
          serverUrl: 'http://127.0.0.1:17493',
          mode: 'remote',
          keepServerRunningOnClose: true,
          customModelsDir: '/custom/models',
        },
        version: 0,
      }),
    },
  });
  try {
    expect(readPreference('voicebox-server', 'customModelsDir')).toBe('/custom/models');
    expect(serverUrl).toBe(getDefaultServerUrl());
    expect(serverUrl).toBe('http://127.0.0.1:17495');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
