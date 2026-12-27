import { expect, test } from 'bun:test';
import { isSTTLanguageSupported, STT_MODEL_NAMES } from './stt';

test('Parakeet labels and language support preserve Whisper and automatic detection', () => {
  expect(STT_MODEL_NAMES.get('parakeet-v3')).toBe('Parakeet v3 (Q8)');
  expect(STT_MODEL_NAMES.get('turbo')).toBe('Whisper Turbo');
  expect(STT_MODEL_NAMES.get('unknown')).toBeUndefined();
  expect(STT_MODEL_NAMES.get('toString')).toBeUndefined();
  expect(isSTTLanguageSupported('parakeet-v3', 'de')).toBe(true);
  expect(isSTTLanguageSupported('parakeet-v3', 'uk')).toBe(true);
  expect(isSTTLanguageSupported('parakeet-v3', 'auto')).toBe(true);
  for (const language of ['ja', 'zh', 'hi', 'ko']) {
    expect(isSTTLanguageSupported('parakeet-v3', language)).toBe(false);
    expect(isSTTLanguageSupported('turbo', language)).toBe(true);
  }
});
