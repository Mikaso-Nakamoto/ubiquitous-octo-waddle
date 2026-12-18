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

/*
 * Планировщик запросов к бесплатному gtx. Раньше долбили каждые 350 мс, пока
 * Google не вырубал нас 429-ой после пары страниц. Теперь:
 * - все запросы идут строго по одному (глобальная очередь-мьютекс);
 * - пауза между запросами адаптивная: старт 800 мс, при успехах медленно
 *   снижается к 500 мс, при 429 — резко растёт (до 6 с) + общий cooldown,
 *   во время которого все ждут, а не продолжают долбить.
 */
let lastRequestAt = 0;
let minIntervalMs = 800;
let cooldownUntil = 0;
let requestChain: Promise<void> = Promise.resolve();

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
  const now = Date.now();
  const wait = Math.max(lastRequestAt + minIntervalMs - now, cooldownUntil - now, 0);
  if (wait > 0) await sleep(wait, signal);
  lastRequestAt = Date.now();
}

function noteGoogleSuccess(): void {
  minIntervalMs = Math.max(500, Math.floor(minIntervalMs * 0.92));
}

function noteGoogleRateLimit(attempt: number): void {
  minIntervalMs = Math.min(6000, Math.ceil(minIntervalMs * 1.8) + 100);
  const backoff = Math.min(30_000, 2000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 600);
  cooldownUntil = Math.max(cooldownUntil, Date.now() + backoff);
}

/** Строгая очередь: следующий запрос к Google не начнётся, пока идёт предыдущий */
async function withGoogleSlot<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = requestChain;
  requestChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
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
  // Весь жизненный цикл запроса (включая паузы при 429) занимает слот очереди:
  // пока один запрос остывает, остальные не усугубляют лимит.
  return withGoogleSlot(async () => {
    const maxAttempts = 4;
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
          throw new ProviderRateLimitError(
            'Google Translate временно ограничил запросы (HTTP 429). Сделайте паузу в минуту и попробуйте снова.',
          );
        }
        noteGoogleRateLimit(attempt); // следующая попытка сама подождёт cooldown в paceRequest
        continue;
      }
      if (!res.ok) throw new Error(`Google Translate HTTP ${res.status}`);
      const translated = extractGtxText((await res.json()) as unknown);
      noteGoogleSuccess();
      return translated;
    }
    throw new ProviderRateLimitError('Google Translate не ответил после повторных попыток.');
  });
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

/* ---------- Блоки с inline-маркерами: Google их не должен видеть ---------- */

const BLOCK_TOKEN_RE = /⟦\s*\d+\s*\/\s*⟧|⟦\s*\/\s*\d+\s*⟧|⟦\s*\d+\s*⟧/;

export function containsBlockMarkers(text: string): boolean {
  return BLOCK_TOKEN_RE.test(text);
}

type BlockSegment = { type: 'token'; value: string } | { type: 'text'; value: string };

export function splitBlockSegments(text: string): BlockSegment[] {
  const segments: BlockSegment[] = [];
  const re = new RegExp(BLOCK_TOKEN_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segments.push({ type: 'text', value: text.slice(last, m.index) });
    segments.push({ type: 'token', value: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ type: 'text', value: text.slice(last) });
  return segments;
}

/** Собирает перевод блока обратно: маркеры — по конструкции, куски — из переводов по порядку */
export function rebuildMarkedTranslation(original: string, chunkTranslations: string[]): string {
  const segments = splitBlockSegments(original);
  let chunkIndex = 0;
  return segments
    .map((seg) => {
      if (seg.type === 'token') return seg.value;
      const core = seg.value.trim();
      if (!core) return seg.value;
      const translated = chunkTranslations[chunkIndex++] ?? core;
      const prefix = /^\s*/.exec(seg.value)?.[0] ?? '';
      const suffix = /\s*$/.exec(seg.value)?.[0] ?? '';
      return prefix + translated.trim() + suffix;
    })
    .join('');
}

/* ---------- Проверка «а перевелось ли вообще» ---------- */

const CYRILLIC_RE = /[\u0400-\u04FF]/g;
const LATIN_RE = /[A-Za-z]/g;

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** Режем длинный текст на предложения: так Google не сможет вернуть кусок «как есть» */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+(?=[A-ZА-Я0-9"“«(])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Бесплатный gtx периодически возвращает длинный фрагмент частично или полностью
 * по-английски (первое предложение «как есть», дальше перевод). Признаки беды:
 * нет ни одной кириллической буквы при английском исходнике, перевод равен
 * исходнику или целое предложение исходника уцелело в переводе дословно.
 */
export function looksUntranslated(source: string, translation: string): boolean {
  const src = source.trim();
  const dst = translation.trim();
  if (!src || !dst) return false;
  if (dst === src) return true;
  if (countMatches(src, LATIN_RE) < 8) return false;
  if (countMatches(dst, CYRILLIC_RE) === 0) return true;
  return splitSentences(src).some((sentence) => sentence.length >= 45 && dst.includes(sentence));
}

export class GoogleTranslateProvider implements TranslationProvider {
  readonly id = 'google';

  /** Блок с маркерами: режем на куски, переводим куски, маркеры возвращаем сами */
  private async translateMarkedItem(
    item: { id: number; text: string },
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<string> {
    const segments = splitBlockSegments(item.text);
    const chunks = segments
      .filter((s): s is Extract<BlockSegment, { type: 'text' }> => s.type === 'text')
      .map((s) => s.value.trim())
      .filter((v) => v.length > 0);
    if (chunks.length === 0) return item.text;

    const subItems = chunks.map((text, id) => ({ id, text }));
    const out = await this.translateBatch({ ...input, items: subItems }, signal);
    const translations = chunks.map((chunk, i) => out.translations[i] ?? chunk);
    return rebuildMarkedTranslation(item.text, translations);
  }

  /**
   * Перевод одного фрагмента с контролем качества: если Google вернул текст
   * частично по-английски — повторяем по предложениям, там «как есть» не пройдёт.
   */
  private async translateVerified(text: string, signal: AbortSignal): Promise<string> {
    const single = (await fetchGoogleRaw(text, signal, 'auto', 'ru')).trim();
    if (!looksUntranslated(text, single)) return single || text;
    const sentences = splitSentences(text);
    if (sentences.length <= 1) return single || text;
    const parts: string[] = [];
    for (const sentence of sentences) {
      const translated = (await fetchGoogleRaw(sentence, signal, 'auto', 'ru')).trim();
      parts.push(translated || sentence);
    }
    return parts.join(' ');
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    const out = await this.translateBatchRaw(input, signal);
    // Контроль качества: gtx иногда отдаёт длинные фрагменты частично
    // по-английски — такие молча не принимаем, переводим повторно.
    // Блочные фрагменты с маркерами пропускаем: их куски проверяются внутри.
    const translations: Record<number, string> = { ...out.translations };
    for (const item of input.items) {
      if (containsBlockMarkers(item.text)) continue;
      const value = translations[item.id];
      if (typeof value !== 'string' || !looksUntranslated(item.text, value)) continue;
      try {
        translations[item.id] = await this.translateVerified(item.text, signal);
      } catch {
        /* повтор не удался — оставляем то, что есть */
      }
    }
    return { ...out, translations };
  }

  private async translateBatchRaw(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) return { translations: {} };

    // Блочные фрагменты с inline-маркерами обрабатываем отдельно: Google
    // маркеры ⟦⟧ при переводе теряет, а без них блок не собрать обратно
    if (input.items.some((item) => containsBlockMarkers(item.text))) {
      const translations: Record<number, string> = {};
      const plainItems: typeof input.items = [];
      for (const item of input.items) {
        if (containsBlockMarkers(item.text)) {
          translations[item.id] = await this.translateMarkedItem(item, input, signal);
        } else {
          plainItems.push(item);
        }
      }
      if (plainItems.length > 0) {
        const out = await this.translateBatchRaw({ ...input, items: plainItems }, signal);
        Object.assign(translations, out.translations);
      }
      return { translations };
    }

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
      const left = await this.translateBatchRaw({ ...input, items: input.items.slice(0, mid) }, signal);
      const right = await this.translateBatchRaw({ ...input, items: input.items.slice(mid) }, signal);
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
