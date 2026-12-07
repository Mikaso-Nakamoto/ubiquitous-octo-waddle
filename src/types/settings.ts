export type ProviderId = 'google' | 'lmstudio' | 'openai' | 'gemini';
export type SubtitleLang = 'ru' | 'en' | 'both';
/** Which language row(s) the current-word highlight applies to in the transcript panel */
export type WordHighlightMode = 'both' | 'en' | 'ru' | 'off';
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

/** One free model from the OpenRouter catalog (cached locally for offline display) */
export interface OpenRouterModelEntry {
  /** e.g. 'meta-llama/llama-3.3-70b-instruct:free' */
  id: string;
  /** Human-readable display name, e.g. 'Meta: Llama 3.3 70B Instruct (free)' */
  name: string;
  /** Context window in tokens (0 = unknown) */
  contextLength: number;
}

export interface OpenRouterConfig {
  apiKey: string;
  /** Selected model id ('' = not chosen yet) */
  model: string;
  /** Cached catalog of free models, refreshed on demand */
  models: OpenRouterModelEntry[];
  /** Epoch ms of the last successful catalog refresh (0 = never) */
  modelsFetchedAt: number;
}

export interface ExtensionSettings {
  enabled: boolean;
  /** Subtitle background opacity: 0.0 to 1.0 */
  bgOpacity: number;
  /** Language shown in the bottom subtitles AND in the transcript panel: ru | en | both (RU+EN parallel) */
  subtitleLang: SubtitleLang;
  /** Custom subtitle block position (user-dragged); null = default bottom-center */
  subtitlePosition: SubtitlePosition | null;
  /** Word highlight in the transcript: both rows / English row only / Russian row only / off */
  wordHighlight: WordHighlightMode;
  /** Highlight color for the English row (hex, e.g. #ffd54f) */
  enHighlightColor: string;
  /** Highlight color for the Russian row (hex, e.g. #7dd3fc) */
  ruHighlightColor: string;
  /** Panel window background color (hex). Used with panelBgOpacity. */
  panelBgColor: string;
  /** Panel window background opacity 0..1 — raise it on light videos for readability */
  panelBgOpacity: number;
  /** Russian transcript line color (hex) */
  panelRuTextColor: string;
  /** English transcript line color (hex) */
  panelEnTextColor: string;
  /** Timestamp pill text ("digits") color (hex) */
  tsTextColor: string;
  /** Timestamp pill background base color (hex; rendered translucent) */
  tsPillBgColor: string;
  /** Chat about the video goes through OpenRouter (cloud); HY-MT2-7B stays a subtitle translator */
  openrouter: OpenRouterConfig;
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
  wordHighlight: 'both',
  enHighlightColor: '#ffd54f',
  ruHighlightColor: '#ffd54f',
  panelBgColor: '#0d0d11',
  panelBgOpacity: 0.88,
  panelRuTextColor: '#f1f1f1',
  panelEnTextColor: '#a9a9a9',
  tsTextColor: '#3ea6ff',
  tsPillBgColor: '#3ea6ff',
  openrouter: {
    apiKey: '',
    model: '',
    models: [],
    modelsFetchedAt: 0,
  },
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
