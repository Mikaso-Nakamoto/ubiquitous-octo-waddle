import {
  clearAllCache,
  getCachedChunk,
  getCachedVideoChunks,
  makeVideoCacheKey,
  putCachedChunk,
} from '../lib/cache-db';
import { createProvider, ProviderRateLimitError } from '../lib/providers';
import { getModelKeyForSettings } from '../lib/storage';
import type {
  HealthCheckResponse,
  RuntimeRequest,
  TranslateChunkResponse,
} from '../types/messages';

interface ActiveRequestEntry {
  controller: AbortController;
  tabId: number;
  videoId: string;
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
        // Non-fatal if webRequestBlocking is unavailable on another browser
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

          case 'GET_CACHED_CHUNKS': {
            const key = makeVideoCacheKey(
              req.videoId,
              req.trackKey,
              req.provider,
              req.modelKey,
            );
            return getCachedVideoChunks(key);
          }

          case 'CLEAR_CACHE':
            return clearAllCache().then(() => ({ ok: true }));

          case 'GET_TAB_STATUS':
            return browser.tabs
              .sendMessage(req.tabId, { type: 'CONTENT_GET_STATUS' })
              .catch(() => null);

          default:
            return undefined;
        }
      },
    );
  },
});

async function handleTranslateChunk(
  req: Extract<RuntimeRequest, { type: 'TRANSLATE_CHUNK' }>,
  tabId: number,
  activeRequests: Map<string, ActiveRequestEntry>,
): Promise<TranslateChunkResponse> {
  const modelKey = getModelKeyForSettings(req.settings);
  const cacheKey = makeVideoCacheKey(
    req.videoId,
    req.trackKey,
    req.settings.provider,
    modelKey,
  );

  // 1. Check IndexedDB cache first
  const cached = await getCachedChunk(cacheKey, req.chunkIndex);
  if (cached && Object.keys(cached).length > 0) {
    return {
      ok: true,
      translations: cached,
      fromCache: true,
    };
  }

  // 2. Abort duplicate in-flight request with same requestKey if any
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
    const provider = createProvider(req.settings);
    const out = await provider.translateBatch(
      {
        videoTitle: req.videoTitle,
        items: req.items,
        previousContext: req.previousContext,
      },
      controller.signal,
    );

    if (controller.signal.aborted) {
      return { ok: false, aborted: true, error: 'Запрос отменён' };
    }

    // Store in IndexedDB cache
    await putCachedChunk(cacheKey, req.videoId, req.chunkIndex, out.translations);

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
