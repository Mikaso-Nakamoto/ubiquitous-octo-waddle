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
    '1. Translate each English subtitle segment independently into natural, concise Russian close in length to the English original for fast on-screen reading.',
    '2. CRITICAL TIMING RULE: Keep STRICT 1-to-1 alignment between each numeric "id" and its own "en" text. NEVER move words between different IDs, NEVER merge two items, and NEVER skip an ID.',
    '3. Use the Video title and Channel name to fix obvious speech-recognition typos in brand/product/person names (e.g., "Enthropic" -> "Anthropic").',
    '4. Keep established IT/AI/brand terms natural in Russian (API, LLM, Claude, Docker, React, prompt).',
    '5. Output ONLY valid JSON matching: {"translations":[{"id":0,"ru":"..."}]}. Every input id must appear exactly once.',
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
  return 'Translate the given English YouTube subtitle line into natural, concise Russian. Output ONLY the Russian translation text, with no quotes, no numbering, and no explanations.';
}

export function buildSingleLineUserPrompt(
  text: string,
  videoTitle: string,
  channelName?: string,
): string {
  const ctx: string[] = [];
  if (videoTitle.trim()) ctx.push(`Video: ${videoTitle.trim()}`);
  if (channelName?.trim()) ctx.push(`Channel: ${channelName.trim()}`);
  return ctx.length > 0 ? `${ctx.join(' | ')}\n\n${text}` : text;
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

/**
 * Guarantees complete 1-to-1 ID alignment for LLM translation batches:
 * 1. Tries full batch JSON call.
 * 2. If any IDs are missing/shifted or JSON fails, recursively splits the batch in half
 *    so small local models cannot silently drop cues or slide timestamps.
 * 3. For single-item recovery, falls back to plain-text translation.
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
    if (hasAllExpectedTranslations(parsed, expectedIds)) {
      return parsed;
    }

    // If only a subset is missing on a multi-item batch AND we didn't suffer an ID shift
    // (i.e. array length matched or most items matched), still recover cleanly via split
    // so shifted IDs are discarded rather than kept at the wrong timestamps!
  } catch (err) {
    if (signal.aborted || err instanceof ProviderRateLimitError) {
      throw err;
    }
  }

  // Recursive split eliminates off-by-one shifts and blank cues on small models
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
  const plainRaw = await callSinglePlain(only);
  const cleaned = stripReasoningTags(plainRaw)
    .replace(/^["«„']+|["»“']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    [only.id]: cleaned || only.text,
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
