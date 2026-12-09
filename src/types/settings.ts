export type ProviderId = 'google' | 'lmstudio' | 'openai' | 'gemini';
export type TargetLang = 'ru' | 'uk' | 'be';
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
  model: string;   // e.g. gemini-3.5-flash-lite
}

export interface ExtensionSettings {
  enabled: boolean;
  /** Subtitle background opacity: 0.0 to 1.0 */
  bgOpacity: number;
  /** Language shown in the bottom subtitles AND in the transcript panel: ru | en | both (RU+EN parallel) */
  subtitleLang: SubtitleLang;
  /** Target language for translation. Only the Google Translate provider honors non-'ru' values (LLM legs stay Russian) */
  translationTarget: TargetLang;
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
  provider: ProviderId;
  lmstudio: LmStudioConfig;
  openai: OpenAiCompatConfig;
  gemini: GeminiConfig;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  bgOpacity: 0.75,
  subtitleLang: 'ru',
  translationTarget: 'ru',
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

export const SETTINGS_STORAGE_KEY = 'yt_ru_subs_settings_v1';
