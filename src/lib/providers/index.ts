import type { ExtensionSettings } from '../../types/settings';
import { GeminiProvider } from './gemini';
import { GoogleTranslateProvider } from './google-translate';
import { LmStudioProvider } from './lm-studio';
import { OpenAiCompatProvider } from './openai-compat';
import type { TranslationProvider } from './types';

export function createProvider(settings: ExtensionSettings): TranslationProvider {
  switch (settings.provider) {
    case 'lmstudio':
      return new LmStudioProvider(settings.lmstudio);
    case 'openai':
      return new OpenAiCompatProvider(settings.openai);
    case 'gemini':
      return new GeminiProvider(settings.gemini);
    case 'google':
    default:
      return new GoogleTranslateProvider(settings.translationTarget);
  }
}

export * from './types';
export { GoogleTranslateProvider } from './google-translate';
export { LmStudioProvider } from './lm-studio';
export { OpenAiCompatProvider } from './openai-compat';
export { GeminiProvider } from './gemini';
