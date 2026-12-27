import { expect, test } from 'bun:test';
import { getSTTLanguage, isSTTLanguageSupported, STT_MODEL_NAMES } from './stt';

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

test('Cohere Nano supports automatic detection, German, and the other Nano languages', () => {
  expect(STT_MODEL_NAMES.get('cohere-nano')).toBe('Cohere Transcribe 2 Nano (Q4)');
  for (const language of ['auto', 'de', 'en', 'fr', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar']) {
    expect(isSTTLanguageSupported('cohere-nano', language)).toBe(true);
  }
  for (const language of ['hi', 'uk', 'ru', 'unknown']) {
    expect(isSTTLanguageSupported('cohere-nano', language)).toBe(false);
  }
});

test('Nano keeps regional language preferences in their supported canonical form', () => {
  expect(isSTTLanguageSupported('cohere-nano', 'de-DE')).toBe(true);
  expect(getSTTLanguage('cohere-nano', 'DE-de')).toBe('de');
  expect(getSTTLanguage('cohere-nano', 'de')).toBe('de');
  expect(getSTTLanguage('cohere-nano', 'AUTO')).toBe('auto');
  expect(getSTTLanguage('cohere-nano', 'uk-UA')).toBe('auto');
  expect(getSTTLanguage('turbo', 'de-DE')).toBe('de-DE');
});
