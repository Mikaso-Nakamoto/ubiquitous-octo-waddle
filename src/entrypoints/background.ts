import {
  clearAllCache,
  getCachedChunk,
  getCachedSummary,
  getCachedVideoChunks,
  makeSummaryCacheKey,
  makeVideoCacheKey,
  putCachedChunk,
  putCachedSummary,
} from '../lib/cache-db';
import {
  createProvider,
  LmStudioProvider,
  ProviderRateLimitError,
  type TranslationProvider,
} from '../lib/providers';
import { translatePlainText } from '../lib/providers/google-translate';
import { getModelKeyForSettings } from '../lib/storage';
import { buildTimestampedTranscript } from '../lib/summary';
import type { VideoSummary } from '../types/captions';
import type {
  GenerateSummaryResponse,
  HealthCheckResponse,
  LookupTranslateResponse,
  RuntimeRequest,
  ThumbnailResponse,
  TranslateChunkResponse,
} from '../types/messages';
import type { ExtensionSettings } from '../types/settings';

interface ActiveRequestEntry {
  controller: AbortController;
  tabId: number;
  videoId: string;
}

/** In-memory LRU for panel lookups — repeats of the same word shouldn't re-hit the network */
const lookupLru = new Map<string, string>();
const LOOKUP_LRU_MAX = 200;

async function handleLookupTranslate(
  req: Extract<RuntimeRequest, { type: 'LOOKUP_TRANSLATE' }>,
): Promise<LookupTranslateResponse> {
  const text = req.text.trim().slice(0, 500);
  if (!text) return { ok: false, error: 'Пустой запрос.' };
  const sourceLang = req.sourceLang === 'ru' ? 'ru' : 'en';
  const target = req.targetLang === 'uk' || req.targetLang === 'be' ? req.targetLang : 'ru';
  const targetLang = sourceLang === 'en' ? target : 'en';
  const key = `${sourceLang}->${targetLang}:${text.toLowerCase()}`;
  const cached = lookupLru.get(key);
  if (cached !== undefined) {
    lookupLru.delete(key);
    lookupLru.set(key, cached);
    return { ok: true, translation: cached };
  }
  try {
    const translation = await translatePlainText(text, sourceLang, targetLang);
    lookupLru.set(key, translation);
    if (lookupLru.size > LOOKUP_LRU_MAX) {
      lookupLru.delete(lookupLru.keys().next().value as string);
    }
    return { ok: true, translation };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Google Translate не ответил.',
    };
  }
}

async function resolveModelKey(
  settings: ExtensionSettings,
  provider: TranslationProvider,
  signal?: AbortSignal,
): Promise<string> {
  if (provider.resolveModelKey) {
    return await provider.resolveModelKey(signal);
  }
  return getModelKeyForSettings(settings);
}

function getSummaryProvider(settings: ExtensionSettings): {
  provider: TranslationProvider;
  providerId: string;
} {
  if (settings.provider === 'google') {
    // Google Translate cannot summarize; automatically try user's local LM Studio
    return {
      provider: new LmStudioProvider(settings.lmstudio),
      providerId: 'lmstudio',
    };
  }
  return {
    provider: createProvider(settings),
    providerId: settings.provider,
  };
}

export default defineBackground({
  persistent: false,
  main() {
    const activeRequests = new Map<string, ActiveRequestEntry>();

    // Strip Origin header on localhost/127.0.0.1 requests in Firefox/Zen so LM Studio works
    // even when "Enable CORS" is not manually toggled in LM Studio Developer settings.
    const webReq = (browser as unknown as {
      webRequest?: {
        onBeforeSendHeaders?: {
          addListener: (
            cb: (details: {
              requestHeaders?: Array<{ name: string; value?: string }>;
            }) => { requestHeaders?: Array<{ name: string; value?: string }> },
            filter: { urls: string[] },
            extraInfoSpec: string[],
          ) => void;
        };
      };
    }).webRequest;

    if (webReq?.onBeforeSendHeaders) {
      try {
        webReq.onBeforeSendHeaders.addListener(
          (details) => {
            if (!details.requestHeaders) return {};
            const filtered = details.requestHeaders.filter(
              (h) => h.name.toLowerCase() !== 'origin',
            );
            return { requestHeaders: filtered };
          },
          { urls: ['http://127.0.0.1/*', 'http://localhost/*'] },
          ['blocking', 'requestHeaders'],
        );
      } catch {
        // Non-fatal if webRequestBlocking is unavailable
      }
    }

    function abortTabRequests(tabId: number, videoId?: string): void {
      for (const [key, entry] of activeRequests.entries()) {
        if (entry.tabId === tabId && (!videoId || entry.videoId === videoId)) {
          entry.controller.abort();
          activeRequests.delete(key);
        }
      }
    }

    browser.tabs.onRemoved.addListener((tabId) => {
      abortTabRequests(tabId);
    });

    browser.runtime.onMessage.addListener(
      (message: unknown, sender): Promise<unknown> | undefined => {
        const req = message as RuntimeRequest | undefined;
        if (!req || typeof req.type !== 'string') return undefined;

        const senderTabId = sender.tab?.id ?? -1;

        switch (req.type) {
          case 'TRANSLATE_CHUNK':
            return handleTranslateChunk(req, senderTabId, activeRequests);

          case 'ABORT_VIDEO_REQUESTS':
            abortTabRequests(senderTabId, req.videoId);
            return Promise.resolve({ ok: true });

          case 'ABORT_CHUNK_REQUEST': {
            const entry = activeRequests.get(req.requestKey);
            if (entry) {
              entry.controller.abort();
              activeRequests.delete(req.requestKey);
            }
            return Promise.resolve({ ok: true });
          }

          case 'HEALTH_CHECK':
            return handleHealthCheck(req);

          case 'GET_CACHED_CHUNKS':
            return handleGetCachedChunks(req);

          case 'CLEAR_CACHE':
            return clearAllCache().then(() => ({ ok: true }));

          case 'OPEN_OPTIONS_PAGE':
            return browser.runtime
              .openOptionsPage()
              .then(() => ({ ok: true }))
              .catch(() => ({ ok: false }));

          case 'GET_TAB_STATUS':
            return browser.tabs
              .sendMessage(req.tabId, { type: 'CONTENT_GET_STATUS' })
              .catch(() => null);

          case 'GET_TAB_TRANSCRIPT':
            return browser.tabs
              .sendMessage(req.tabId, { type: 'CONTENT_GET_TRANSCRIPT' })
              .catch(() => null);

          case 'SEEK_TAB_VIDEO':
            return browser.tabs
              .sendMessage(req.tabId, {
                type: 'CONTENT_SEEK_TO',
                timeSec: req.timeSec,
              })
              .catch(() => ({ ok: false }));

          case 'GET_CACHED_SUMMARY':
            return handleGetCachedSummary(req);

          case 'GENERATE_SUMMARY':
            return handleGenerateSummary(req);

          case 'GET_VIDEO_THUMBNAIL':
            return handleGetVideoThumbnail(req);

          case 'PING':
            return Promise.resolve({ ok: true });

          case 'LOOKUP_TRANSLATE':
            return handleLookupTranslate(req);

          default:
            return undefined;
        }
      },
    );
  },
});

async function handleGetCachedChunks(
  req: Extract<RuntimeRequest, { type: 'GET_CACHED_CHUNKS' }>,
): Promise<Record<number, Record<number, string>>> {
  const provider = createProvider(req.settings);
  const modelKey = await resolveModelKey(req.settings, provider);
  const key = makeVideoCacheKey(
    req.videoId,
    req.trackKey,
    req.settings.provider,
    modelKey,
  );
  return getCachedVideoChunks(key);
}

async function handleTranslateChunk(
  req: Extract<RuntimeRequest, { type: 'TRANSLATE_CHUNK' }>,
  tabId: number,
  activeRequests: Map<string, ActiveRequestEntry>,
): Promise<TranslateChunkResponse> {
  const provider = createProvider(req.settings);

  // Abort duplicate in-flight request with same requestKey if any
  const existing = activeRequests.get(req.requestKey);
  if (existing) {
    existing.controller.abort();
    activeRequests.delete(req.requestKey);
  }

  const controller = new AbortController();
  activeRequests.set(req.requestKey, {
    controller,
    tabId,
    videoId: req.videoId,
  });

  try {
    // Resolve real model key first (so LM Studio `auto` isolates caches per loaded model);
    // for Google Translate the cache is namespaced by TARGET language (ru/uk/be share the endpoint)
    const modelKey =
      req.settings.provider === 'google'
        ? `google:${req.settings.translationTarget}`
        : await resolveModelKey(req.settings, provider, controller.signal);
    const cacheKey = makeVideoCacheKey(
      req.videoId,
      req.trackKey,
      req.settings.provider,
      modelKey,
    );

    const expectedIds = req.items.map((it) => it.id);
    const hasAllIds = (map: Record<number, string> | null): boolean =>
      Boolean(
        map &&
          expectedIds.every(
            (id) => typeof map[id] === 'string' && map[id].trim().length > 0,
          ),
      );

    const cached = await getCachedChunk(cacheKey, req.chunkIndex);
    if (cached && hasAllIds(cached)) {
      return {
        ok: true,
        translations: cached,
        fromCache: true,
        resolvedModel: modelKey.includes(':') ? modelKey.split(':').slice(1).join(':') : undefined,
      };
    }

    const out = await provider.translateBatch(
      {
        videoTitle: req.videoTitle,
        channelName: req.channelName,
        items: req.items,
        previousContext: req.previousContext,
      },
      controller.signal,
    );

    if (controller.signal.aborted) {
      return { ok: false, aborted: true, error: 'Запрос отменён' };
    }

    const finalModelKey = out.resolvedModel
      ? `${req.settings.provider}:${out.resolvedModel}`
      : modelKey;
    const finalCacheKey = makeVideoCacheKey(
      req.videoId,
      req.trackKey,
      req.settings.provider,
      finalModelKey,
    );

    if (hasAllIds(out.translations)) {
      await putCachedChunk(finalCacheKey, req.videoId, req.chunkIndex, out.translations);
    }

    return {
      ok: true,
      translations: out.translations,
      fromCache: false,
      resolvedModel: out.resolvedModel,
    };
  } catch (err) {
    if (
      controller.signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError')
    ) {
      return { ok: false, aborted: true, error: 'Запрос отменён' };
    }

    if (err instanceof ProviderRateLimitError) {
      return { ok: false, rateLimited: true, error: err.message };
    }

    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Неизвестная ошибка перевода',
    };
  } finally {
    const current = activeRequests.get(req.requestKey);
    if (current?.controller === controller) {
      activeRequests.delete(req.requestKey);
    }
  }
}

async function handleGetCachedSummary(
  req: Extract<RuntimeRequest, { type: 'GET_CACHED_SUMMARY' }>,
): Promise<VideoSummary | null> {
  const { provider, providerId } = getSummaryProvider(req.settings);
  const modelKey = await resolveModelKey(req.settings, provider);
  const cacheKey = makeSummaryCacheKey(req.videoId, providerId, `${modelKey}:v2`);
  return getCachedSummary(cacheKey);
}

async function handleGenerateSummary(
  req: Extract<RuntimeRequest, { type: 'GENERATE_SUMMARY' }>,
): Promise<GenerateSummaryResponse> {
  if (!req.cues || req.cues.length === 0) {
    return { ok: false, error: 'Нет текста субтитров для создания конспекта.' };
  }

  const { provider, providerId } = getSummaryProvider(req.settings);
  if (!provider.summarizeTranscript) {
    return {
      ok: false,
      error: 'Для конспекта нужна LLM (LM Studio, OpenAI или Gemini).',
    };
  }

  const controller = new AbortController();

  try {
    const modelKey = await resolveModelKey(req.settings, provider, controller.signal);
    const cacheKey = makeSummaryCacheKey(req.videoId, providerId, `${modelKey}:v2`);

    if (!req.forceRefresh) {
      const cached = await getCachedSummary(cacheKey);
      if (cached) {
        return { ok: true, summary: cached, fromCache: true };
      }
    }

    const maxCueSec = Math.max(
      1,
      ...req.cues.map((c) => Math.floor((c.endMs || c.startMs) / 1000)),
    );
    const transcript = buildTimestampedTranscript(req.cues, 8000);
    const out = await provider.summarizeTranscript(
      {
        videoTitle: req.videoTitle,
        channelName: req.channelName,
        transcript,
      },
      controller.signal,
    );

    const sanitizedChapters = out.chapters
      .map((ch) => {
        let sec = ch.timeSec;
        if (sec > maxCueSec) {
          const mm = Math.floor(sec / 100);
          const ss = sec % 100;
          if (ss < 60 && mm * 60 + ss <= maxCueSec) {
            sec = mm * 60 + ss;
          } else {
            sec = maxCueSec;
          }
        }
        return { ...ch, timeSec: Math.max(0, sec) };
      })
      .sort((a, b) => a.timeSec - b.timeSec);

    const summary: VideoSummary = {
      videoId: req.videoId,
      tldr: out.tldr,
      takeaways: out.takeaways,
      chapters: sanitizedChapters,
      provider: providerId,
      model: out.resolvedModel,
      createdAt: Date.now(),
    };

    const finalModelKey = `${providerId}:${out.resolvedModel}:v2`;
    const finalCacheKey = makeSummaryCacheKey(req.videoId, providerId, finalModelKey);
    await putCachedSummary(finalCacheKey, summary);

    return { ok: true, summary, fromCache: false };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Не удалось сгенерировать конспект.';
    if (req.settings.provider === 'google' && msg.includes('LM Studio')) {
      return {
        ok: false,
        error:
          'Для AI-конспекта запустите Local Server в LM Studio (127.0.0.1:1234) или выберите OpenAI / Gemini.',
      };
    }
    return { ok: false, error: msg };
  }
}

async function handleHealthCheck(
  req: Extract<RuntimeRequest, { type: 'HEALTH_CHECK' }>,
): Promise<HealthCheckResponse> {
  try {
    const provider = createProvider(req.settings);
    const res = await provider.healthCheck();
    return {
      ok: res.ok,
      message: res.message,
      models: res.models,
      resolvedModel: res.resolvedModel,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Ошибка проверки соединения',
    };
  }
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

/**
 * Fetches the YouTube thumbnail for palette sampling.
 * Extension event page is not subject to page CORS, so this works without
 * changing anything on youtube.com.
 */
async function handleGetVideoThumbnail(
  req: Extract<RuntimeRequest, { type: 'GET_VIDEO_THUMBNAIL' }>,
): Promise<ThumbnailResponse> {
  try {
    if (!VIDEO_ID_RE.test(req.videoId)) {
      return { ok: false, error: 'invalid videoId' };
    }
    // hqdefault exists for every video (480×360)
    const res = await fetch(
      `https://i.ytimg.com/vi/${encodeURIComponent(req.videoId)}/hqdefault.jpg`,
      { cache: 'force-cache' },
    );
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > 2_000_000) {
      return { ok: false, error: 'empty or too large' };
    }
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return {
      ok: true,
      dataUrl: `data:image/jpeg;base64,${btoa(binary)}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'thumbnail fetch failed',
    };
  }
}
