import type { STTModel } from '@/lib/api/types';

export const STT_MODEL_NAMES = new Map([
  ['parakeet-v3', 'Parakeet v3 (Q8)'],
  ['cohere-nano', 'Cohere Transcribe 2 Nano (Q4)'],
  ['base', 'Whisper Base'],
  ['small', 'Whisper Small'],
  ['medium', 'Whisper Medium'],
  ['large', 'Whisper Large'],
  ['turbo', 'Whisper Turbo'],
]);

const PARAKEET_LANGUAGES = new Set([
  'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it',
  'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'ru', 'uk',
]);

export const COHERE_NANO_EXTRA_LANGUAGES = new Map([
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['el', 'Greek'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['ko', 'Korean'],
  ['vi', 'Vietnamese'],
  ['ar', 'Arabic'],
]);

const COHERE_NANO_BASE_LANGUAGES = new Set(['auto', 'de', 'en', 'fr', 'es', 'zh', 'ja']);

function cohereNanoLanguageCode(language: string): string {
  return language.split('-', 1)[0].toLowerCase();
}

export function isSTTLanguageSupported(model: STTModel, language: string): boolean {
  if (model === 'cohere-nano') {
    const code = cohereNanoLanguageCode(language);
    return COHERE_NANO_BASE_LANGUAGES.has(code) || COHERE_NANO_EXTRA_LANGUAGES.has(code);
  }
  return model !== 'parakeet-v3' || language === 'auto' || PARAKEET_LANGUAGES.has(language);
}

export function getSTTLanguage(model: STTModel, language: string): string {
  if (!isSTTLanguageSupported(model, language)) return 'auto';
  return model === 'cohere-nano' ? cohereNanoLanguageCode(language) : language;
}
