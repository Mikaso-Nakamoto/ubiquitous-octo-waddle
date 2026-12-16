import type { DisplayMode, ExtensionSettings, ProviderId } from './settings';

export type PageTranslateState =
  | 'idle'
  | 'collecting'
  | 'translating'
  | 'done'
  | 'error';

export interface PageStatus {
  state: PageTranslateState;
  translated: number;
  total: number;
  provider: ProviderId;
  mode: DisplayMode;
  message: string;
  url: string;
  title: string;
}

/** Messages sent to Background via browser.runtime.sendMessage */
export type RuntimeRequest =
  | {
      type: 'TRANSLATE_BATCH';
      items: Array<{ id: number; text: string }>;
      pageTitle: string;
      siteHost: string;
      settings: ExtensionSettings;
    }
  | {
      type: 'TRANSLATE_TEXT';
      text: string;
      pageTitle: string;
      siteHost: string;
      settings: ExtensionSettings;
    }
  | { type: 'HEALTH_CHECK'; settings: ExtensionSettings }
  | { type: 'CLEAR_TRANSLATION_CACHE' }
  | { type: 'OPEN_OPTIONS_PAGE' }
  | { type: 'PING' };

export type TranslateBatchResponse =
  | { ok: true; translations: Record<number, string>; resolvedModel?: string }
  | { ok: false; aborted?: boolean; rateLimited?: boolean; error: string };

export type TranslateTextResponse =
  | { ok: true; translation: string; resolvedModel?: string }
  | { ok: false; error: string };

export interface HealthCheckResponse {
  ok: boolean;
  message: string;
  models?: string[];
  resolvedModel?: string;
}

/** Messages sent from popup/background to the content script in a tab */
export type ContentRequest =
  | { type: 'CONTENT_TRANSLATE_PAGE' }
  | { type: 'CONTENT_SET_MODE'; mode: DisplayMode }
  | { type: 'CONTENT_RESTORE_PAGE' }
  | { type: 'CONTENT_TOGGLE_PAGE' }
  | { type: 'CONTENT_GET_STATUS' }
  | { type: 'SHOW_SELECTION_TRANSLATION'; original: string; translation: string };
