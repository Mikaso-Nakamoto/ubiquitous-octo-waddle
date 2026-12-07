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
import { getModelKeyForSettings } from '../lib/storage';
import { buildTimestampedTranscript } from '../lib/summary';
import type { VideoSummary } from '../types/captions';
import type {
  GenerateSummaryResponse,
  HealthCheckResponse,
  OpenRouterChatResponse,
  OpenRouterModelsResponse,
  RuntimeRequest,
  ThumbnailResponse,
  TranslateChunkResponse,
} from '../types/messages';
import type { ExtensionSettings, OpenRouterModelEntry } from '../types/settings';

interface ActiveRequestEntry {
  controller: AbortController;
  tabId: number;
  videoId: string;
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

          case 'OPENROUTER_LIST_MODELS':
            return handleOpenRouterListModels();

          case 'OPENROUTER_CHAT':
            return handleOpenRouterChat(req, senderTabId, activeRequests);

          case 'ABORT_CHAT_REQUEST': {
            const entry = activeRequests.get(`chat:${req.requestKey}`);
            if (entry) {
              entry.controller.abort();
              activeRequests.delete(`chat:${req.requestKey}`);
            }
            return Promise.resolve({ ok: true });
          }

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
    // Resolve real model key first (so LM Studio `auto` isolates caches per loaded model)
    const modelKey = await resolveModelKey(req.settings, provider, controller.signal);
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
    const transcript = buildTimestampedTranscript(req.cues, 13500);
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

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

function extractErrorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; code?: number | string } };
    if (parsed?.error?.message) {
      return parsed.error.message.slice(0, 300);
    }
  } catch {
    // fall through to raw text
  }
  return body.trim().slice(0, 300);
}

function fmtMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Lists FREE models from the public OpenRouter catalog (no key required) */
async function handleOpenRouterListModels(): Promise<OpenRouterModelsResponse> {
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { ok: false, error: `OpenRouter вернул HTTP ${res.status}` };
    }
    const json = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const data = Array.isArray(json?.data) ? json.data : [];
    const models: OpenRouterModelEntry[] = [];
    for (const m of data) {
      const id = typeof m?.id === 'string' ? m.id : '';
      if (!id) continue;
      const pricing = (m?.pricing ?? {}) as Record<string, unknown>;
      const free =
        id.endsWith(':free') ||
        (pricing.prompt === '0' && pricing.completion === '0');
      if (!free) continue;
      const ctxRaw =
        typeof m?.context_length === 'number' && Number.isFinite(m.context_length)
          ? m.context_length
          : 0;
      const name =
        typeof m?.name === 'string' && m.name.trim() ? m.name.trim() : id;
      models.push({
        id,
        name: name.slice(0, 200),
        contextLength: Math.max(0, Math.round(ctxRaw)),
      });
    }
    models.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    return { ok: true, models };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Не удалось получить список моделей',
    };
  }
}

function buildChatSystemPrompt(req: Extract<RuntimeRequest, { type: 'OPENROUTER_CHAT' }>): string {
  const lines: string[] = [
    'You are Babel Fish, an AI assistant embedded in a YouTube video page. Answer questions about the video described below.',
    'Rules:',
    '1. Answer in Russian unless the user explicitly asks for another language.',
    '2. Treat the VIDEO CONTEXT (summary + transcript excerpts with timestamps) as the primary source of truth. When you rely on a transcript excerpt, cite it inline as [mm:ss].',
    '3. If the context does not contain the answer, say so honestly, then answer from general knowledge and mark it as such.',
    '4. Be concise and to the point. Plain text only — no markdown headings, no tables, no code fences unless the user asks for code. Short paragraphs and simple lists are fine.',
    '5. Never invent URLs, quotes, or facts about the video.',
    '',
    'VIDEO CONTEXT',
    `Title: ${req.videoTitle || 'unknown'}`,
    `Channel: ${req.channelName || 'unknown'}`,
  ];

  const tldr = req.context.tldr?.trim();
  if (tldr) {
    lines.push(`Summary (TLDR): ${tldr}`);
  }
  const takeaways = (req.context.takeaways ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
  if (takeaways.length > 0) {
    lines.push('Key takeaways:');
    for (const t of takeaways) lines.push(`- ${t}`);
  }
  const cues = (req.context.cues ?? []).slice(0, 8);
  if (cues.length > 0) {
    lines.push('Relevant transcript excerpts:');
    let total = 0;
    for (const cue of cues) {
      const line = `[${fmtMs(cue.startMs)}] ${cue.text}`;
      if (total + line.length > 1800) break;
      total += line.length;
      lines.push(line);
    }
  }
  if (!tldr && takeaways.length === 0 && cues.length === 0) {
    lines.push('(No summary/transcript available yet — answer from general knowledge and say the context is missing.)');
  }
  return lines.join('\n');
}

/** Non-streaming chat completion through OpenRouter for the video-chat feature */
async function handleOpenRouterChat(
  req: Extract<RuntimeRequest, { type: 'OPENROUTER_CHAT' }>,
  tabId: number,
  activeRequests: Map<string, ActiveRequestEntry>,
): Promise<OpenRouterChatResponse> {
  const apiKey = req.settings.openrouter?.apiKey?.trim() ?? '';
  if (!apiKey) {
    return {
      ok: false,
      error: 'Не задан ключ OpenRouter. Откройте настройки расширения → «Чат · OpenRouter».',
    };
  }
  const model = req.settings.openrouter?.model?.trim() ?? '';
  if (!model) {
    return {
      ok: false,
      error: 'Модель не выбрана. Нажмите на кнопку модели слева от поля ввода и выберите модель из списка.',
    };
  }

  const messages = [
    { role: 'system' as const, content: buildChatSystemPrompt(req) },
    ...req.history
      .slice(-8)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content?.trim())
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })),
    { role: 'user' as const, content: req.question },
  ];

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 75_000);
  // Registered so the panel's "cancel" button (ABORT_CHAT_REQUEST) and tab close can stop it
  activeRequests.set(`chat:${req.requestKey}`, {
    controller,
    tabId,
    videoId: 'chat',
  });
  try {
    const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://github.com/Mikaso-Nakamoto/ubiquitous-octo-waddle',
        'X-Title': 'Babel Fish',
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        max_tokens: 900,
        messages,
      }),
      signal: controller.signal,
    });

    if (res.status === 429) {
      const detail = extractErrorDetail(await res.text().catch(() => ''));
      return {
        ok: false,
        rateLimited: true,
        error:
          `Лимит OpenRouter (HTTP 429)${detail ? ` — ${detail}` : ''}. ` +
          'Чаще всего это суточный лимит бесплатных моделей (у :free он ограничен, и он общий для всех бесплатных моделей аккаунта) либо временный перегруз модели у провайдера. ' +
          'Что сделать: выбрать другую бесплатную модель в списке (кнопка модели слева от поля ввода), либо повторить позже; лимиты снимаются после полуночи UTC.',
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: `Ключ OpenRouter отклонён (HTTP ${res.status}). Проверьте его в настройках расширения.`,
      };
    }
    if (res.status === 402) {
      return {
        ok: false,
        error: 'Недостаточно средств/кредитов на аккаунте OpenRouter (HTTP 402).',
      };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        error: `OpenRouter вернул HTTP ${res.status}: ${extractErrorDetail(text)}`,
      };
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      error?: { message?: string };
    };
    const raw = json?.choices?.[0]?.message?.content;
    const answer =
      typeof raw === 'string'
        ? raw.trim()
        : Array.isArray(raw)
          ? raw.map((part) => part?.text ?? '').join('').trim()
          : '';
    if (!answer) {
      return {
        ok: false,
        error: json?.error?.message || 'Пустой ответ модели — попробуйте другую модель или повторите позже.',
      };
    }
    return { ok: true, answer, model: json?.model || model };
  } catch (err) {
    if (controller.signal.aborted) {
      return timedOut
        ? { ok: false, error: 'Модель не ответила за 75 секунд (таймаут). Попробуйте снова.' }
        : { ok: false, aborted: true, error: 'Запрос отменён.' };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Ошибка запроса к OpenRouter',
    };
  } finally {
    clearTimeout(timer);
    activeRequests.delete(`chat:${req.requestKey}`);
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
