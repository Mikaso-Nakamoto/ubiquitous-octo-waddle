import { createProvider, ProviderRateLimitError, type TranslationProvider } from '../lib/providers';
import { getModelKeyForSettings, loadSettings } from '../lib/storage';
import { hashText } from '../lib/text-utils';
import type {
  HealthCheckResponse,
  RuntimeRequest,
  TranslateBatchResponse,
  TranslateTextResponse,
} from '../types/messages';
import type { ExtensionSettings } from '../types/settings';

/*
 * Кросс-страничный кэш переводов, ПЕРСИСТЕНТНЫЙ (storage.local): раньше жил
 * только в памяти background-процесса, поэтому каждая следующая страница того
 * же сайта заново переводила те же меню, футеры и кнопки — и после пары
 * страниц Google закономерно отдавал 429. Теперь повторные строки стоят
 * ноль запросов и переживают перезапуск браузера.
 */
const CACHE_STORAGE_KEY = 'babel_boson_translation_cache_v1';
const CACHE_MAX = 5000;
let translationCache: Map<string, string> | null = null;
let cacheLoadPromise: Promise<void> | null = null;
let cacheSaveTimer: ReturnType<typeof setTimeout> | undefined;

async function ensureCacheLoaded(): Promise<void> {
  if (translationCache) return;
  if (!cacheLoadPromise) {
    cacheLoadPromise = (async () => {
      try {
        const stored = await browser.storage.local.get(CACHE_STORAGE_KEY);
        const raw = stored[CACHE_STORAGE_KEY] as Record<string, string> | undefined;
        translationCache = new Map(raw ? Object.entries(raw) : []);
      } catch {
        translationCache = new Map();
      }
    })();
  }
  await cacheLoadPromise;
}

function scheduleCacheSave(): void {
  if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = undefined;
    if (!translationCache) return;
    void browser.storage.local
      .set({ [CACHE_STORAGE_KEY]: Object.fromEntries(translationCache) })
      .catch(() => undefined);
  }, 800);
}

function cacheGet(key: string): string | undefined {
  if (!translationCache) return undefined;
  const v = translationCache.get(key);
  if (v !== undefined) {
    translationCache.delete(key);
    translationCache.set(key, v);
  }
  return v;
}
function cacheSet(key: string, value: string): void {
  if (!translationCache) return;
  translationCache.set(key, value);
  while (translationCache.size > CACHE_MAX) {
    translationCache.delete(translationCache.keys().next().value as string);
  }
  scheduleCacheSave();
}

async function clearTranslationCache(): Promise<void> {
  await ensureCacheLoaded();
  translationCache?.clear();
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = undefined;
  }
  await browser.storage.local.remove(CACHE_STORAGE_KEY).catch(() => undefined);
}

/** Одинаковые батчи, уже летящие к провайдеру, не запускаются второй раз */
const inFlightBatches = new Map<string, Promise<TranslateBatchResponse>>();

async function resolveCachePrefix(settings: ExtensionSettings, provider: TranslationProvider): Promise<string> {
  let modelKey = getModelKeyForSettings(settings);
  if (provider.resolveModelKey) {
    try {
      modelKey = await provider.resolveModelKey();
    } catch {
      /* fall back to settings-based key */
    }
  }
  return `${settings.provider}:${modelKey}:`;
}

async function handleTranslateBatch(
  req: Extract<RuntimeRequest, { type: 'TRANSLATE_BATCH' }>,
  signal: AbortSignal,
): Promise<TranslateBatchResponse> {
  // Дедуп в полёте: тот же набор фрагментов тем же провайдером уже переводится
  const flightKey = `${req.settings.provider}:${req.items.map((i) => hashText(i.text)).join(',')}`;
  const existing = inFlightBatches.get(flightKey);
  if (existing) return existing;
  const promise = handleTranslateBatchInner(req, signal);
  inFlightBatches.set(flightKey, promise);
  try {
    return await promise;
  } finally {
    inFlightBatches.delete(flightKey);
  }
}

async function handleTranslateBatchInner(
  req: Extract<RuntimeRequest, { type: 'TRANSLATE_BATCH' }>,
  signal: AbortSignal,
): Promise<TranslateBatchResponse> {
  try {
    await ensureCacheLoaded();
    const provider = createProvider(req.settings);
    const prefix = await resolveCachePrefix(req.settings, provider);

    const translations: Record<number, string> = {};
    const missing: Array<{ id: number; text: string }> = [];
    const seenInBatch = new Map<string, number[]>();

    for (const item of req.items) {
      const key = prefix + hashText(item.text);
      const cached = cacheGet(key);
      if (cached !== undefined) {
        translations[item.id] = cached;
      } else {
        missing.push(item);
        const ids = seenInBatch.get(key) ?? [];
        ids.push(item.id);
        seenInBatch.set(key, ids);
      }
    }

    if (missing.length > 0) {
      const out = await provider.translateBatch(
        { pageTitle: req.pageTitle, siteHost: req.siteHost, items: missing },
        signal,
      );
      for (const item of missing) {
        const value = out.translations[item.id];
        if (typeof value === 'string' && value.trim()) {
          translations[item.id] = value;
          cacheSet(prefix + hashText(item.text), value);
        }
      }
      return { ok: true, translations, resolvedModel: out.resolvedModel };
    }
    return { ok: true, translations };
  } catch (err) {
    if (signal.aborted) return { ok: false, aborted: true, error: 'Запрос отменён' };
    return {
      ok: false,
      rateLimited: err instanceof ProviderRateLimitError,
      error: err instanceof Error ? err.message : 'Ошибка перевода',
    };
  }
}

async function handleTranslateText(
  req: Extract<RuntimeRequest, { type: 'TRANSLATE_TEXT' }>,
  signal: AbortSignal,
): Promise<TranslateTextResponse> {
  const text = req.text.trim().slice(0, 2000);
  if (!text) return { ok: false, error: 'Пустой текст.' };
  const res = await handleTranslateBatch(
    {
      type: 'TRANSLATE_BATCH',
      items: [{ id: 0, text }],
      pageTitle: req.pageTitle,
      siteHost: req.siteHost,
      settings: req.settings,
    },
    signal,
  );
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, translation: res.translations[0] ?? text, resolvedModel: res.resolvedModel };
}

async function handleHealthCheck(
  req: Extract<RuntimeRequest, { type: 'HEALTH_CHECK' }>,
): Promise<HealthCheckResponse> {
  const provider = createProvider(req.settings);
  return provider.healthCheck();
}

const SELECTION_MENU_ID = 'babel-boson-translate-selection';

export default defineBackground({
  persistent: false,
  main() {
    const activeRequests = new Map<string, AbortController>();

    // Как и в YouTube-версии: режем Origin на localhost, иначе LM Studio без CORS не отвечает
    const webReq = (browser as unknown as {
      webRequest?: {
        onBeforeSendHeaders?: {
          addListener: (
            cb: (details: { requestHeaders?: Array<{ name: string; value?: string }> }) => {
              requestHeaders?: Array<{ name: string; value?: string }>;
            },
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
            return {
              requestHeaders: details.requestHeaders.filter((h) => h.name.toLowerCase() !== 'origin'),
            };
          },
          { urls: ['http://127.0.0.1/*', 'http://localhost/*'] },
          ['blocking', 'requestHeaders'],
        );
      } catch {
        /* non-fatal */
      }
    }

    // Контекстное меню: перевод выделения
    try {
      browser.contextMenus.removeAll().then(() => {
        browser.contextMenus.create({
          id: SELECTION_MENU_ID,
          title: 'Перевести выделение (Babel Boson)',
          contexts: ['selection'],
        });
      });
    } catch {
      /* contextMenus может быть недоступно в некоторых сборках */
    }

    browser.contextMenus.onClicked.addListener(async (info, tab) => {
      if (info.menuItemId !== SELECTION_MENU_ID || !tab?.id) return;
      const text = (info.selectionText ?? '').trim();
      if (!text) return;
      const settings = await loadSettings();
      const controller = new AbortController();
      const res = await handleTranslateText(
        { type: 'TRANSLATE_TEXT', text, pageTitle: tab.title ?? '', siteHost: '', settings },
        controller.signal,
      );
      await browser.tabs
        .sendMessage(tab.id, {
          type: 'SHOW_SELECTION_TRANSLATION',
          original: text,
          translation: res.ok ? res.translation : `Ошибка: ${res.error}`,
        })
        .catch(() => null);
    });

    browser.tabs.onRemoved.addListener((tabId) => {
      for (const [key, controller] of activeRequests.entries()) {
        if (key.startsWith(`${tabId}:`)) {
          controller.abort();
          activeRequests.delete(key);
        }
      }
    });

    browser.runtime.onMessage.addListener((message: unknown, sender): Promise<unknown> | undefined => {
      const req = message as RuntimeRequest | undefined;
      if (!req || typeof req.type !== 'string') return undefined;
      const tabId = sender.tab?.id ?? -1;

      switch (req.type) {
        case 'TRANSLATE_BATCH': {
          const key = `${tabId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
          const controller = new AbortController();
          activeRequests.set(key, controller);
          return handleTranslateBatch(req, controller.signal).finally(() => activeRequests.delete(key));
        }
        case 'TRANSLATE_TEXT': {
          const controller = new AbortController();
          return handleTranslateText(req, controller.signal);
        }
        case 'HEALTH_CHECK':
          return handleHealthCheck(req);
        case 'CLEAR_TRANSLATION_CACHE':
          return clearTranslationCache().then(() => ({ ok: true }));
        case 'OPEN_OPTIONS_PAGE':
          return browser.runtime.openOptionsPage().then(() => ({ ok: true })).catch(() => ({ ok: false }));
        case 'PING':
          return Promise.resolve({ ok: true });
        default:
          return undefined;
      }
    });
  },
});
