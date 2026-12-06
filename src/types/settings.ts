export type ProviderId = 'google' | 'lmstudio' | 'openai' | 'gemini';
export type SubtitleLang = 'ru' | 'en' | 'both';
/** Subtitle block position as fractions (0..1) of the player box; null = default bottom-center */
export interface SubtitlePosition {
  x: number;
  y: number;
}

export interface LmStudioConfig {
  baseUrl: string; // e.g. http://127.0.0.1:1234/v1
  model: string;   // 'auto' or specific model id
}

export interface OpenAiCompatConfig {
  baseUrl: string; // e.g. https://api.openai.com/v1
  apiKey: string;
  model: string;   // e.g. gpt-4o-mini
}

export interface GeminiConfig {
  apiKey: string;
  model: string;   // e.g. gemini-2.5-flash-lite
}

export interface ExtensionSettings {
  enabled: boolean;
  /** Subtitle background opacity: 0.0 to 1.0 */
  bgOpacity: number;
  /** Language shown in the bottom subtitles AND in the transcript panel: ru | en | both (RU+EN parallel) */
  subtitleLang: SubtitleLang;
  /** Custom subtitle block position (user-dragged); null = default bottom-center */
  subtitlePosition: SubtitlePosition | null;
  provider: ProviderId;
  lmstudio: LmStudioConfig;
  openai: OpenAiCompatConfig;
  gemini: GeminiConfig;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  bgOpacity: 0.75,
  subtitleLang: 'ru',
  subtitlePosition: null,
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
    model: 'gemini-2.5-flash-lite',
  },
};

export const SETTINGS_STORAGE_KEY = 'yt_ru_subs_settings_v1';
