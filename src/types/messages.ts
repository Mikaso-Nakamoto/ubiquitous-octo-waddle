import type { VideoCaptionMeta } from './captions';
import type { ExtensionSettings, ProviderId } from './settings';

export const BRIDGE_CHANNEL = 'YT_RU_SUBS_BRIDGE_V1';

export type MainToIsolatedPayload =
  | {
      type: 'TIMEDTEXT_CAPTURED';
      videoId: string;
      url: string;
      lang: string;
      kind: string;
      tlang: string;
      body: string;
    }
  | {
      type: 'TRACK_META_READY';
      meta: VideoCaptionMeta;
    }
  | {
      type: 'FALLBACK_RU_TIMEDTEXT';
      requestId: string;
      ok: boolean;
      body?: string;
      error?: string;
    }
  | {
      type: 'TRANSCRIPT_FALLBACK_RESULT';
      requestId: string;
      ok: boolean;
      cues?: Array<{ startMs: number; endMs: number; text: string }>;
      error?: string;
    };

/** Messages sent from MAIN world -> ISOLATED content script via window.postMessage */
export type MainToIsolatedMessage = MainToIsolatedPayload & {
  channel: typeof BRIDGE_CHANNEL;
  direction: 'main-to-isolated';
};

export type IsolatedToMainPayload =
  | {
      type: 'PREPARE_ENGLISH_TRACK';
      videoId: string;
      activatePlayerCaptions: boolean;
    }
  | {
      type: 'FETCH_YOUTUBE_RU_FALLBACK';
      requestId: string;
      videoId: string;
      capturedEnglishUrl: string;
    }
  | {
      type: 'FETCH_TRANSCRIPT_FALLBACK';
      requestId: string;
      videoId: string;
    };

/** Messages sent from ISOLATED content script -> MAIN world via window.postMessage */
export type IsolatedToMainMessage = IsolatedToMainPayload & {
  channel: typeof BRIDGE_CHANNEL;
  direction: 'isolated-to-main';
};

export type PlayerStatusKind =
  | 'idle'
  | 'disabled'
  | 'loading_track'
  | 'translating'
  | 'ready'
  | 'no_english_captions'
  | 'error';

export interface TabVideoStatus {
  videoId: string | null;
  videoTitle: string;
  status: PlayerStatusKind;
  message: string;
  provider: ProviderId;
  resolvedModel?: string;
  translatedChunks: number;
  totalChunks: number;
  playbackRate: number;
}

/** Messages sent to Background Event Page via browser.runtime.sendMessage */
export type RuntimeRequest =
  | {
      type: 'TRANSLATE_CHUNK';
      requestKey: string;
      videoId: string;
      trackKey: string;
      videoTitle: string;
      chunkIndex: number;
      items: Array<{ id: number; text: string }>;
      previousContext: string[];
      settings: ExtensionSettings;
    }
  | {
      type: 'ABORT_VIDEO_REQUESTS';
      videoId?: string;
    }
  | {
      type: 'ABORT_CHUNK_REQUEST';
      requestKey: string;
    }
  | {
      type: 'HEALTH_CHECK';
      settings: ExtensionSettings;
    }
  | {
      type: 'GET_CACHED_CHUNKS';
      videoId: string;
      trackKey: string;
      provider: ProviderId;
      modelKey: string;
    }
  | {
      type: 'CLEAR_CACHE';
    }
  | {
      type: 'GET_TAB_STATUS';
      tabId: number;
    };

export type TranslateChunkResponse =
  | {
      ok: true;
      translations: Record<number, string>;
      fromCache: boolean;
      resolvedModel?: string;
    }
  | {
      ok: false;
      aborted?: boolean;
      rateLimited?: boolean;
      error: string;
    };

export interface HealthCheckResponse {
  ok: boolean;
  message: string;
  models?: string[];
  resolvedModel?: string;
}
