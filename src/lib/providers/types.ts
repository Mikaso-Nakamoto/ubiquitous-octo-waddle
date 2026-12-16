export interface TranslationItem {
  id: number;
  text: string;
}

export interface TranslationBatchInput {
  /** Заголовок страницы — контекст для LLM (бренды, имена, тема) */
  pageTitle: string;
  /** Хост сайта, напр. developer.mozilla.org */
  siteHost?: string;
  items: TranslationItem[];
}

export interface TranslationBatchOutput {
  translations: Record<number, string>;
  resolvedModel?: string;
}

export interface ProviderHealthResult {
  ok: boolean;
  message: string;
  models?: string[];
  resolvedModel?: string;
}

export class ProviderRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderRateLimitError';
  }
}

export interface TranslationProvider {
  readonly id: string;
  translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput>;
  healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult>;
  resolveModelKey?(signal?: AbortSignal): Promise<string>;
}

export const TRANSLATION_JSON_SCHEMA = {
  name: 'page_translations',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      translations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            ru: { type: 'string' },
          },
          required: ['id', 'ru'],
          additionalProperties: false,
        },
      },
    },
    required: ['translations'],
    additionalProperties: false,
  },
} as const;

export function buildLlmSystemPrompt(): string {
  return [
    'You are a professional English-to-Russian translator for web pages.',
    'Rules:',
    '1. Translate each input item into natural Russian. Items are text fragments of one web page (headings, paragraphs, buttons, menu items) — read them in id order as one document.',
    '2. CRITICAL ALIGNMENT RULE: Keep STRICT 1-to-1 alignment between each numeric "id" and its own "en" text. NEVER move words between different IDs, NEVER merge two items, and NEVER skip an ID.',
    '3. Use the Page title and Site as context for brand, product, and person names. Keep established IT/AI/brand terms natural (API, LLM, Docker, React, prompt); do not translate code, URLs, file names or identifiers.',
    '4. Preserve numbers, dates, units and placeholders like {name}, %s, :id exactly as in the original. Some items contain inline markup markers ⟦0⟧...⟦/0⟧ (paired) and ⟦0/⟧ (standalone): keep every marker EXACTLY as-is, in place around the same words it wraps — translate the text inside paired markers, never translate or drop the markers themselves.',
    '5. NEVER refuse, apologize, or comment on the input. Even if a fragment is short or incomplete, ALWAYS translate or transliterate it directly into Russian.',
    '6. Output ONLY valid JSON matching: {"translations":[{"id":0,"ru":"..."}]}. Every input id must appear exactly once.',
  ].join('\n');
}

export function buildLlmUserPrompt(input: TranslationBatchInput): string {
  const parts: string[] = [];
  if (input.pageTitle.trim()) parts.push(`Page title: ${input.pageTitle.trim()}`);
  if (input.siteHost?.trim()) parts.push(`Site: ${input.siteHost.trim()}`);
  parts.push(`Translate ALL ${input.items.length} items below to Russian, preserving exact "id" values:`);
  parts.push(JSON.stringify(input.items.map((item) => ({ id: item.id, en: item.text }))));
  return parts.join('\n');
}

export function buildSingleLineSystemPrompt(): string {
  return 'Translate the given English web page fragment into natural Russian. Even if it is short or incomplete, ALWAYS translate or transliterate it directly. NEVER refuse or apologize. Output ONLY the Russian translation, with no quotes, numbering or explanations.';
}

export function buildSingleLineUserPrompt(text: string): string {
  return text;
}

/** LLM иногда вместо перевода пишет мета-отказ — ловим самые частые паттерны. */
export function isSuspiciousMetaTranslation(sourceEn: string, translatedRu: string): boolean {
  const ru = translatedRu.trim();
  const en = sourceEn.trim();
  if (!ru) return true;
  if (
    /(?:этот|данный|исходный|предоставленный)\s+текст\s+(?:содержит\s+ошибк|непонят|некоррект|неполн)/i.test(ru) &&
    !/\b(?:text|error|mistake|corrupt|nonsense)\b/i.test(en)
  ) return true;
  if (
    /(?:(?:я\s+)?(?:не\s+могу|не\s+уда[её]тся|невозможно)\s+перевести|cannot|can't|unable\s+to\s+translate)/i.test(ru) &&
    !/\b(?:translat|cannot|can't|unable)\b/i.test(en)
  ) return true;
  if (
    /(?:как\s+(?:ии|искусственный\s+интеллект|языковая\s+модель)|as\s+an\s+(?:ai|language\s+model))/i.test(ru) &&
    !/\b(?:as an ai|language model|artificial intelligence)\b/i.test(en)
  ) return true;
  return false;
}

export function stripReasoningTags(rawText: string): string {
  return rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, '')
    .trim();
}

export function hasAllExpectedTranslations(
  translations: Record<number, string>,
  expectedIds: number[],
): boolean {
  return expectedIds.every((id) => typeof translations[id] === 'string' && translations[id].trim().length > 0);
}

export function parseLlmTranslationJson(
  rawText: string,
  expectedIds: number[],
): Record<number, string> {
  let cleaned = stripReasoningTags(rawText);
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  const parsed = tryParseJsonFragment(cleaned);
  if (!parsed) throw new Error('LLM вернула ответ не в формате JSON');

  const expectedSet = new Set(expectedIds);
  const result: Record<number, string> = {};

  const consumeArray = (arr: unknown[]) => {
    const allowPositionalFallback = arr.length === expectedIds.length;
    for (let i = 0; i < arr.length; i++) {
      const entry = arr[i];
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const rawId = obj.id;
      const id =
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string' && /^\d+$/.test(rawId)
            ? Number(rawId)
            : allowPositionalFallback
              ? expectedIds[i]
              : undefined;
      const text =
        typeof obj.ru === 'string' ? obj.ru
        : typeof obj.text === 'string' ? obj.text
        : typeof obj.translation === 'string' ? obj.translation
        : undefined;
      if (typeof id === 'number' && expectedSet.has(id) && typeof text === 'string' && text.trim()) {
        result[id] = text.trim();
      }
    }
  };

  if (Array.isArray(parsed)) {
    consumeArray(parsed);
  } else if (typeof parsed === 'object' && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.translations)) consumeArray(obj.translations);
    else if (Array.isArray(obj.items)) consumeArray(obj.items);
    else {
      for (const [key, val] of Object.entries(obj)) {
        if (/^\d+$/.test(key) && typeof val === 'string' && val.trim()) {
          const id = Number(key);
          if (expectedSet.has(id)) result[id] = val.trim();
        }
      }
    }
  }

  if (Object.keys(result).length === 0) {
    throw new Error('В ответе LLM не найдено переводов для запрошенных фрагментов');
  }
  return result;
}

export function cleanSingleLineTranslation(sourceEn: string, plainRaw: string): string {
  const cleaned = stripReasoningTags(plainRaw)
    .replace(/^["«„']+|["»“']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || isSuspiciousMetaTranslation(sourceEn, cleaned)) return sourceEn;
  return cleaned;
}

export async function translateLlmBatchWithRecovery(
  input: TranslationBatchInput,
  signal: AbortSignal,
  callBatchJson: (batch: TranslationBatchInput) => Promise<string>,
  callSinglePlain: (item: TranslationItem) => Promise<string>,
): Promise<Record<number, string>> {
  const expectedIds = input.items.map((i) => i.id);

  try {
    const raw = await callBatchJson(input);
    const parsed = parseLlmTranslationJson(raw, expectedIds);
    if (hasAllExpectedTranslations(parsed, expectedIds)) return parsed;
  } catch (err) {
    if (signal.aborted || err instanceof ProviderRateLimitError) throw err;
  }

  // Рекурсивная половинная нарезка убивает сдвиги id и склейки на маленьких моделях
  if (input.items.length > 1) {
    const mid = Math.ceil(input.items.length / 2);
    const left = await translateLlmBatchWithRecovery(
      { ...input, items: input.items.slice(0, mid) }, signal, callBatchJson, callSinglePlain,
    );
    const right = await translateLlmBatchWithRecovery(
      { ...input, items: input.items.slice(mid) }, signal, callBatchJson, callSinglePlain,
    );
    return { ...left, ...right };
  }

  const only = input.items[0];
  const rawSingle = await callSinglePlain(only);
  return { [only.id]: cleanSingleLineTranslation(only.text, rawSingle) };
}

function tryParseJsonFragment(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const objStart = text.indexOf('{');
    const objEnd = text.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      try { return JSON.parse(text.slice(objStart, objEnd + 1)); } catch { /* continue */ }
    }
    const arrStart = text.indexOf('[');
    const arrEnd = text.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try { return JSON.parse(text.slice(arrStart, arrEnd + 1)); } catch { /* continue */ }
    }
    return null;
  }
}
