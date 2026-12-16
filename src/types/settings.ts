export type ProviderId = 'google' | 'lmstudio' | 'openai' | 'gemini';

/** replace = EN-текст заменяется RU; bilingual = перевод добавляется рядом с оригиналом */
export type DisplayMode = 'replace' | 'bilingual';

export interface LmStudioConfig {
  baseUrl: string; // e.g. http://127.0.0.1:1234/v1
  model: string; // 'auto' or specific model id
}

export interface OpenAiCompatConfig {
  baseUrl: string; // e.g. https://api.openai.com/v1
  apiKey: string;
  model: string; // e.g. gpt-4o-mini
}

export interface GeminiConfig {
  apiKey: string;
  model: string; // e.g. gemini-3.5-flash-lite
}

export interface ExtensionSettings {
  enabled: boolean;
  /** Автоматически переводить английские страницы при открытии */
  autoTranslate: boolean;
  /** Как показывать перевод страницы по умолчанию */
  displayMode: DisplayMode;
  provider: ProviderId;
  lmstudio: LmStudioConfig;
  openai: OpenAiCompatConfig;
  gemini: GeminiConfig;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  autoTranslate: false,
  displayMode: 'replace',
  provider: 'google',
  lmstudio: {
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'auto',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  },
  gemini: {
    apiKey: '',
    model: 'gemini-3.5-flash-lite',
  },
};

export const SETTINGS_STORAGE_KEY = 'babel_boson_settings_v1';
