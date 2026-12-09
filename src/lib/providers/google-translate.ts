import {
  ProviderRateLimitError,
  type ProviderHealthResult,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

export type GtxLang = 'en' | 'ru' | 'uk' | 'be';

function googleEndpoint(sourceLang: GtxLang, targetLang: GtxLang): string {
  return `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sourceLang}&tl=${targetLang}&dt=t`;
}

const MIN_INTERVAL_MS = 350;
let lastRequestAt = 0;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function paceRequest(signal: AbortSignal): Promise<void> {
  const now = Date.now();
  const wait = MIN_INTERVAL_MS - (now - lastRequestAt);
  if (wait > 0) {
    await sleep(wait, signal);
  }
  lastRequestAt = Date.now();
}

export function extractGtxText(json: unknown): string {
  if (!Array.isArray(json) || !Array.isArray(json[0])) {
    throw new Error('Неожиданный формат ответа Google Translate');
  }
  return (json[0] as unknown[])
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('');
}

async function fetchGoogleRaw(
  text: string,
  signal: AbortSignal,
  sourceLang: GtxLang = 'en',
  targetLang: GtxLang = 'ru',
): Promise<string> {
  let attempt = 0;
  const maxAttempts = 3;

  while (attempt < maxAttempts) {
    attempt++;
    await paceRequest(signal);

    const body = new URLSearchParams({ q: text }).toString();
    const res = await fetch(googleEndpoint(sourceLang, targetLang), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body,
      signal,
    });

    if (res.status === 429 || res.status === 503) {
      if (attempt >= maxAttempts) {
        throw new ProviderRateLimitError(
          'Google Translate временно ограничил запросы (HTTP 429).',
        );
      }
      await sleep(1200 * attempt * attempt, signal);
      continue;
    }

    if (!res.ok) {
      throw new Error(`Google Translate HTTP ${res.status}`);
    }

    return extractGtxText((await res.json()) as unknown);
  }

  throw new ProviderRateLimitError('Google Translate не ответил после повторных попыток.');
}

/**
 * Splits a batched Google Translate response marked with `<m0>...</m0>` or `[[0]]` markers.
 */
export function buildMarkedBatch(items: Array<{ id: number; text: string }>): string {
  return items.map((item, idx) => `§§${idx}§§ ${item.text}`).join('\n');
}

export function parseMarkedBatch(
  translated: string,
  items: Array<{ id: number; text: string }>,
): Record<number, string> | null {
  // Match §§0§§ allowing whitespace/spaces that Google may insert around symbols
  const regex = /§\s*§\s*(\d+)\s*§\s*§/g;
  const matches: Array<{ idx: number; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(translated)) !== null) {
    matches.push({
      idx: Number(m[1]),
      start: m.index,
      end: m.index + m[0].length,
    });
  }

  if (matches.length !== items.length) {
    return null;
  }

  const result: Record<number, string> = {};
  for (let i = 0; i < matches.length; i++) {
    const curr = matches[i];
    if (curr.idx !== i) return null;
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : translated.length;
    const value = translated.slice(curr.end, nextStart).replace(/\s+/g, ' ').trim();
    result[items[i].id] = value || items[i].text;
  }

  return result;
}

export class GoogleTranslateProvider implements TranslationProvider {
  readonly id = 'google';
  private readonly target: GtxLang;

  constructor(target: GtxLang = 'ru') {
    this.target = target === 'uk' || target === 'be' ? target : 'ru';
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) {
      return { translations: {} };
    }

    // Try batched translation with numeric markers first
    const joined = buildMarkedBatch(input.items);
    const raw = await fetchGoogleRaw(joined, signal, 'en', this.target);
    const parsed = parseMarkedBatch(raw, input.items);

    if (parsed) {
      return { translations: parsed };
    }

    // Fallback: line-by-line match if newline count matches
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^§\s*§\s*\d+\s*§\s*§\s*/, '').trim())
      .filter(Boolean);

    if (lines.length === input.items.length) {
      const translations: Record<number, string> = {};
      for (let i = 0; i < input.items.length; i++) {
        translations[input.items[i].id] = lines[i];
      }
      return { translations };
    }

    // Last resort: translate smaller halves recursively so cues stay aligned
    if (input.items.length > 1) {
      const mid = Math.ceil(input.items.length / 2);
      const left = await this.translateBatch(
        { ...input, items: input.items.slice(0, mid) },
        signal,
      );
      const right = await this.translateBatch(
        { ...input, items: input.items.slice(mid) },
        signal,
      );
      return {
        translations: { ...left.translations, ...right.translations },
      };
    }

    // Single item
    const single = await fetchGoogleRaw(input.items[0].text, signal, 'en', this.target);
    return {
      translations: {
        [input.items[0].id]: single.trim() || input.items[0].text,
      },
    };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      signal?.addEventListener('abort', () => controller.abort(), { once: true });

      const out = await fetchGoogleRaw('Hello world', controller.signal, 'en', this.target);
      clearTimeout(timeout);

      return {
        ok: Boolean(out.trim()),
        message: `Google Translate доступен («${out.trim()}»)`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Ошибка подключения к Google Translate',
      };
    }
  }
}


/**
 * One-shot plain translation through the free gtx endpoint.
 * Self-aborts after `timeoutMs` so a hung connection doesn't wedge the caller.
 */
export async function translatePlainText(
  text: string,
  sourceLang: GtxLang,
  targetLang: GtxLang,
  timeoutMs = 12_000,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchGoogleRaw(text, controller.signal, sourceLang, targetLang);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('Google Translate не ответил вовремя. Проверьте сеть.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
