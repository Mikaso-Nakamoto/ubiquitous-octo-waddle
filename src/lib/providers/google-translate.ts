import {
  ProviderRateLimitError,
  type ProviderHealthResult,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

export type GtxLang = 'auto' | 'en' | 'ru' | 'uk' | 'be';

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
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function paceRequest(signal: AbortSignal): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait, signal);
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
  sourceLang: GtxLang = 'auto',
  targetLang: GtxLang = 'ru',
): Promise<string> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await paceRequest(signal);
    const res = await fetch(googleEndpoint(sourceLang, targetLang), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: text }).toString(),
      signal,
    });

    if (res.status === 429 || res.status === 503) {
      if (attempt >= maxAttempts) {
        throw new ProviderRateLimitError('Google Translate временно ограничил запросы (HTTP 429).');
      }
      await sleep(1200 * attempt * attempt, signal);
      continue;
    }
    if (!res.ok) throw new Error(`Google Translate HTTP ${res.status}`);
    return extractGtxText((await res.json()) as unknown);
  }
  throw new ProviderRateLimitError('Google Translate не ответил после повторных попыток.');
}

export function buildMarkedBatch(items: Array<{ id: number; text: string }>): string {
  return items.map((item, idx) => `§§${idx}§§ ${item.text}`).join('\n');
}

export function parseMarkedBatch(
  translated: string,
  items: Array<{ id: number; text: string }>,
): Record<number, string> | null {
  const regex = /§\s*§\s*(\d+)\s*§\s*§/g;
  const matches: Array<{ idx: number; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(translated)) !== null) {
    matches.push({ idx: Number(m[1]), start: m.index, end: m.index + m[0].length });
  }
  if (matches.length !== items.length) return null;

  const result: Record<number, string> = {};
  for (let i = 0; i < matches.length; i++) {
    if (matches[i].idx !== i) return null;
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : translated.length;
    const value = translated.slice(matches[i].end, nextStart).replace(/\s+/g, ' ').trim();
    result[items[i].id] = value || items[i].text;
  }
  return result;
}

export class GoogleTranslateProvider implements TranslationProvider {
  readonly id = 'google';

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) return { translations: {} };

    const joined = buildMarkedBatch(input.items);
    const raw = await fetchGoogleRaw(joined, signal, 'auto', 'ru');
    const parsed = parseMarkedBatch(raw, input.items);
    if (parsed) return { translations: parsed };

    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^§\s*§\s*\d+\s*§\s*§\s*/, '').trim())
      .filter(Boolean);
    if (lines.length === input.items.length) {
      const translations: Record<number, string> = {};
      for (let i = 0; i < input.items.length; i++) translations[input.items[i].id] = lines[i];
      return { translations };
    }

    if (input.items.length > 1) {
      const mid = Math.ceil(input.items.length / 2);
      const left = await this.translateBatch({ ...input, items: input.items.slice(0, mid) }, signal);
      const right = await this.translateBatch({ ...input, items: input.items.slice(mid) }, signal);
      return { translations: { ...left.translations, ...right.translations } };
    }

    const single = await fetchGoogleRaw(input.items[0].text, signal, 'auto', 'ru');
    return { translations: { [input.items[0].id]: single.trim() || input.items[0].text } };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      signal?.addEventListener('abort', () => controller.abort(), { once: true });
      const out = await fetchGoogleRaw('Hello world', controller.signal, 'en', 'ru');
      clearTimeout(timeout);
      return { ok: Boolean(out.trim()), message: `Google Translate доступен («${out.trim()}»)` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Ошибка подключения к Google Translate',
      };
    }
  }
}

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
