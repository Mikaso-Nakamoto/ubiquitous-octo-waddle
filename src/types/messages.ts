import type { VideoCaptionMeta, VideoSummary } from './captions';
import type { ExtensionSettings, OpenRouterModelEntry, ProviderId } from './settings';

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
  channelName: string;
  durationSec: number;
  hasTranscript: boolean;
  status: PlayerStatusKind;
  message: string;
  provider: ProviderId;
  resolvedModel?: string;
  translatedChunks: number;
  totalChunks: number;
  playbackRate: number;
}

export interface TabTranscriptPayload {
  videoId: string;
  videoTitle: string;
  channelName: string;
  durationSec: number;
  videoUrl: string;
  cues: Array<{ startMs: number; endMs: number; text: string }>;
}

/** Video context attached to a chat request (already summarized upstream) */
export interface ChatContextPayload {
  tldr?: string;
  takeaways?: string[];
  cues?: Array<{ startMs: number; text: string }>;
}

/** Messages sent to Background Event Page via browser.runtime.sendMessage */
export type RuntimeRequest =
  | {
      type: 'TRANSLATE_CHUNK';
      requestKey: string;
      videoId: string;
      trackKey: string;
      videoTitle: string;
      channelName: string;
      chunkIndex: number;
      items: Array<{ id: number; text: string; maxChars: number }>;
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
      settings: ExtensionSettings;
    }
  | {
      type: 'CLEAR_CACHE';
    }
  | {
      type: 'OPEN_OPTIONS_PAGE';
    }
  | {
      type: 'GET_TAB_STATUS';
      tabId: number;
    }
  | {
      type: 'GET_TAB_TRANSCRIPT';
      tabId: number;
    }
  | {
      type: 'SEEK_TAB_VIDEO';
      tabId: number;
      timeSec: number;
    }
  | {
      type: 'GET_CACHED_SUMMARY';
      videoId: string;
      settings: ExtensionSettings;
    }
  | {
      type: 'GENERATE_SUMMARY';
      videoId: string;
      videoTitle: string;
      channelName: string;
      cues: Array<{ startMs: number; endMs: number; text: string }>;
      settings: ExtensionSettings;
      forceRefresh?: boolean;
    }
  | {
      type: 'GET_VIDEO_THUMBNAIL';
      videoId: string;
    }
  | {
      type: 'OPENROUTER_LIST_MODELS';
    }
  | {
      type: 'OPENROUTER_CHAT';
      videoTitle: string;
      channelName: string;
      question: string;
      requestKey: string;
      history: Array<{ role: 'user' | 'assistant'; content: string }>;
      context: ChatContextPayload;
      settings: ExtensionSettings;
    }
  | {
      type: 'ABORT_CHAT_REQUEST';
      requestKey: string;
    };

export type GenerateSummaryResponse =
  | {
      ok: true;
      summary: VideoSummary;
      fromCache: boolean;
    }
  | {
      ok: false;
      error: string;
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

export type ThumbnailResponse =
  | {
      ok: true;
      dataUrl: string;
    }
  | {
      ok: false;
      error?: string;
    };

export type OpenRouterModelsResponse =
  | { ok: true; models: OpenRouterModelEntry[] }
  | { ok: false; error: string };

export type OpenRouterChatResponse =
  | { ok: true; answer: string; model: string }
  | { ok: false; error: string; rateLimited?: boolean; aborted?: boolean };
