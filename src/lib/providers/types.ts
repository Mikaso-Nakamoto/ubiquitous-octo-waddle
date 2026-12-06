import type { SummaryChapter } from '../../types/captions';

export interface TranslationItem {
  id: number;
  text: string;
  /** Optional target Russian character budget (~19 CPS) */
  maxChars?: number;
}

export interface TranslationBatchInput {
  videoTitle: string;
  channelName?: string;
  items: TranslationItem[];
  previousContext: string[];
}

export interface TranslationBatchOutput {
  translations: Record<number, string>;
  resolvedModel?: string;
}

export interface SummaryGenerationOutput {
  tldr: string;
  takeaways?: string[];
  chapters: SummaryChapter[];
  resolvedModel: string;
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
  summarizeTranscript?(
    input: { videoTitle: string; channelName: string; transcript: string },
    signal: AbortSignal,
  ): Promise<SummaryGenerationOutput>;
  resolveModelKey?(signal?: AbortSignal): Promise<string>;
}

export const TRANSLATION_JSON_SCHEMA = {
  name: 'subtitle_translations',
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
    'You are a professional English-to-Russian YouTube subtitle translator.',
    'Rules:',
    '1. Each input item is a complete English sentence (occasionally an unavoidable fragment of a longer one). Translate each into natural, concise Russian, keeping it close in length to the English original for fast on-screen reading. Read in id order, the batch must form grammatically correct, fluent Russian — with correct endings, gender and number agreement.',
    '2. CRITICAL TIMING RULE: Keep STRICT 1-to-1 alignment between each numeric "id" and its own "en" text. NEVER move words between different IDs, NEVER merge two items, and NEVER skip an ID.',
    '3. Use the Video title and Channel name as context for brand, product, and person names (e.g., Anthropic, Claude).',
    '4. Keep established IT/AI/brand terms natural in Russian (API, LLM, Claude, Docker, React, prompt).',
    '5. NEVER refuse, apologize, or comment on the input (never output phrases like "не понимаю", "текст содержит ошибки", or "не могу перевести"). Even if a segment is short, incomplete, or noisy, ALWAYS translate or transliterate it directly into Russian.',
    '6. Output ONLY valid JSON matching: {"translations":[{"id":0,"ru":"..."}]}. Every input id must appear exactly once.',
  ].join('\n');
}

export function buildLlmUserPrompt(input: TranslationBatchInput): string {
  const parts: string[] = [];
  if (input.videoTitle.trim()) {
    parts.push(`Video title: ${input.videoTitle.trim()}`);
  }
  if (input.channelName?.trim()) {
    parts.push(`Channel: ${input.channelName.trim()}`);
  }
  if (input.previousContext.length > 0) {
    parts.push(
      'Previous lines (context only, do NOT include in output):',
    );
    for (const line of input.previousContext.slice(-2)) {
      parts.push(`- ${line}`);
    }
  }
  parts.push(
    `Translate ALL ${input.items.length} items below to Russian, preserving exact "id" values:`,
  );
  parts.push(
    JSON.stringify(input.items.map((item) => ({ id: item.id, en: item.text }))),
  );
  return parts.join('\n');
}

export function buildSingleLineSystemPrompt(): string {
  return 'Translate the given English YouTube subtitle line into natural, concise Russian. Even if the line is short, incomplete, or contains unusual names, ALWAYS translate or transliterate it directly. NEVER refuse, apologize, or say the text contains errors. Output ONLY the Russian translation text, with no quotes, no numbering, and no explanations.';
}

export function buildSingleLineUserPrompt(
  text: string,
  _videoTitle: string,
  _channelName?: string,
): string {
  return text;
}

/**
 * Detects when an LLM outputs a meta-commentary refusal ("Ничего не понимаю — этот текст
 * содержит ошибки.", "Извините, я не могу перевести...", etc.) instead of translating
 * `sourceEn`. Checks `sourceEn` so genuine dialogue about errors/translation is not flagged.
 */
export function isSuspiciousMetaTranslation(
  sourceEn: string,
  translatedRu: string,
): boolean {
  const ru = translatedRu.trim();
  const en = sourceEn.trim();
  if (!ru) return true;

  if (
    /(?:этот|данный|исходный|предоставленный)\s+текст\s+(?:содержит\s+ошибк|непонят|некоррект|неполн|поврежд|искаж|бессмыслен)/i.test(
      ru,
    ) &&
    !/\b(?:text|error|errors|mistake|mistakes|typo|corrupt|garbled|nonsense)\b/i.test(en)
  ) {
    return true;
  }

  if (
    /(?:ничего\s+не\s+понимаю.*ошибк|(?:я\s+)?не\s+понимаю\s+(?:этот|данный|исходный)\s+текст)/i.test(
      ru,
    ) &&
    !/\b(?:understand|error|errors|mistake|text)\b/i.test(en)
  ) {
    return true;
  }

  if (
    /(?:(?:я\s+)?(?:не\s+могу|не\s+уда[её]тся|невозможно)\s+перевести|(?:cannot|can't|unable\s+to)\s+translate)/i.test(
      ru,
    ) &&
    !/\b(?:translat|cannot|can't|unable)\b/i.test(en)
  ) {
    return true;
  }

  if (
    /(?:пожалуйста,?\s*)?(?:предоставьте|пришлите|уточните|введите)\s+(?:корректн|полн|исходн|текст|контекст)/i.test(
      ru,
    ) &&
    !/\b(?:provide|send|clarify|enter|context|text)\b/i.test(en)
  ) {
    return true;
  }

  if (
    /(?:как\s+(?:ии|искусственный\s+интеллект|языковая\s+модель)|as\s+an\s+(?:ai|language\s+model))/i.test(
      ru,
    ) &&
    !/\b(?:as an ai|language model|artificial intelligence)\b/i.test(en)
  ) {
    return true;
  }

  if (
    /^(?:i\s+(?:don't|do\s+not)\s+understand|this\s+text\s+contains\s+errors|sorry,?\s+i\s+can(?:not|'t))/i.test(
      ru,
    ) &&
    !/\b(?:understand|error|errors|sorry)\b/i.test(en)
  ) {
    return true;
  }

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
  for (const id of expectedIds) {
    const val = translations[id];
    if (typeof val !== 'string' || !val.trim()) {
      return false;
    }
  }
  return true;
}

/**
 * Resiliently extracts `{ id -> ru }` translations from an LLM text response.
 * Guards against ID shifting by rejecting positional fallback whenever array length
 * does not match `expectedIds.length`.
 */
export function parseLlmTranslationJson(
  rawText: string,
  expectedIds: number[],
): Record<number, string> {
  let cleaned = stripReasoningTags(rawText);

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const parsed = tryParseJsonFragment(cleaned);
  if (!parsed) {
    throw new Error('LLM вернула ответ не в формате JSON');
  }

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
        typeof obj.ru === 'string'
          ? obj.ru
          : typeof obj.text === 'string'
            ? obj.text
            : typeof obj.translation === 'string'
              ? obj.translation
              : undefined;
      if (
        typeof id === 'number' &&
        expectedSet.has(id) &&
        typeof text === 'string' &&
        text.trim()
      ) {
        result[id] = text.trim();
      }
    }
  };

  if (Array.isArray(parsed)) {
    consumeArray(parsed);
  } else if (typeof parsed === 'object' && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.translations)) {
      consumeArray(obj.translations);
    } else if (Array.isArray(obj.items)) {
      consumeArray(obj.items);
    } else {
      for (const [key, val] of Object.entries(obj)) {
        if (/^\d+$/.test(key) && typeof val === 'string' && val.trim()) {
          const id = Number(key);
          if (expectedSet.has(id)) {
            result[id] = val.trim();
          }
        }
      }
    }
  }

  if (Object.keys(result).length === 0) {
    throw new Error('В ответе LLM не найдено переводов для запрошенных сегментов');
  }

  return result;
}

export function cleanSingleLineTranslation(
  sourceEn: string,
  plainRaw: string,
): string {
  const cleaned = stripReasoningTags(plainRaw)
    .replace(/^["«„']+|["»“']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || isSuspiciousMetaTranslation(sourceEn, cleaned)) {
    return sourceEn;
  }
  return cleaned;
}

async function translateSinglePlainWithGuard(
  item: TranslationItem,
  callSinglePlain: (item: TranslationItem) => Promise<string>,
): Promise<string> {
  const plainRaw = await callSinglePlain(item);
  return cleanSingleLineTranslation(item.text, plainRaw);
}

/**
 * Checks if a multi-item batch shows signs of cross-cue merge/ID-shift:
 * - any item has a refusal/meta-commentary (often happens when earlier cues merged and left an ID stranded), or
 * - two adjacent items got identical Russian text even though their English sources differ.
 */
function hasBatchAlignmentRedFlag(
  items: TranslationItem[],
  parsed: Record<number, string>,
): boolean {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const ru = parsed[item.id] ?? '';
    if (isSuspiciousMetaTranslation(item.text, ru)) {
      return true;
    }
    if (i > 0) {
      const prev = items[i - 1];
      const prevRu = (parsed[prev.id] ?? '').trim().toLowerCase();
      const currRu = ru.trim().toLowerCase();
      const prevEn = prev.text.trim().toLowerCase();
      const currEn = item.text.trim().toLowerCase();
      if (currRu.length >= 6 && currRu === prevRu && currEn !== prevEn) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Guarantees complete 1-to-1 ID alignment for LLM translation batches:
 * 1. Tries full batch JSON call.
 * 2. If any IDs are missing/shifted, a refusal appears, or adjacent translations collide,
 *    recursively splits the batch in half so small local models cannot slide timestamps.
 * 3. For single-item recovery, falls back to plain-text translation with refusal guard.
 */
export async function translateLlmBatchWithRecovery(
  input: TranslationBatchInput,
  signal: AbortSignal,
  callBatchJson: (batch: TranslationBatchInput) => Promise<string>,
  callSinglePlain: (item: TranslationItem) => Promise<string>,
): Promise<Record<number, string>> {
  if (input.items.length === 0) return {};

  const expectedIds = input.items.map((i) => i.id);

  try {
    const raw = await callBatchJson(input);
    const parsed = parseLlmTranslationJson(raw, expectedIds);
    if (
      hasAllExpectedTranslations(parsed, expectedIds) &&
      !hasBatchAlignmentRedFlag(input.items, parsed)
    ) {
      return parsed;
    }
  } catch (err) {
    if (signal.aborted || err instanceof ProviderRateLimitError) {
      throw err;
    }
  }

  // Recursive split eliminates off-by-one shifts, merged cues, and blank gaps on small models
  if (input.items.length > 1) {
    const mid = Math.ceil(input.items.length / 2);
    const left = await translateLlmBatchWithRecovery(
      { ...input, items: input.items.slice(0, mid) },
      signal,
      callBatchJson,
      callSinglePlain,
    );
    const right = await translateLlmBatchWithRecovery(
      { ...input, items: input.items.slice(mid) },
      signal,
      callBatchJson,
      callSinglePlain,
    );
    return { ...left, ...right };
  }

  // Single item plain-text fallback — impossible to shift IDs or leave blank
  const only = input.items[0];
  const recovered = await translateSinglePlainWithGuard(only, callSinglePlain);
  return {
    [only.id]: recovered,
  };
}

function tryParseJsonFragment(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const objStart = text.indexOf('{');
    const objEnd = text.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      try {
        return JSON.parse(text.slice(objStart, objEnd + 1));
      } catch {
        // continue
      }
    }
    const arrStart = text.indexOf('[');
    const arrEnd = text.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(text.slice(arrStart, arrEnd + 1));
      } catch {
        // continue
      }
    }
    return null;
  }
}
