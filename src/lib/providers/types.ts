import type { SummaryChapter } from '../../types/captions';

export interface TranslationItem {
  id: number;
  text: string;
  /** Target Russian character budget (~19 CPS reading speed) */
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
    '1. Translate each English subtitle segment into natural, idiomatic, concise Russian suitable for real-time on-screen reading.',
    '2. Reading speed (isochrony): aim to stay near each item\'s "maxChars" budget by trimming English filler words ("you know", "actually", "kind of", stutters) while preserving 100% of the factual meaning.',
    '3. Use the Video title and Channel name to fix obvious speech-recognition typos in brand/product/person names (e.g., "Enthropic" -> "Anthropic").',
    '4. Keep established IT/AI/brand terms natural in Russian (API, LLM, Claude, Docker, React, prompt).',
    '5. Preserve the exact numeric "id" for every item. Never merge, skip, or reorder items.',
    '6. Output ONLY valid JSON matching: {"translations":[{"id":0,"ru":"..."}]}. No commentary.',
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
      'Previous translated lines (context only, do NOT include in output):',
    );
    for (const line of input.previousContext.slice(-3)) {
      parts.push(`- ${line}`);
    }
  }
  parts.push('Translate these items to Russian:');
  parts.push(
    JSON.stringify(
      input.items.map((item) =>
        item.maxChars
          ? { id: item.id, text: item.text, maxChars: item.maxChars }
          : { id: item.id, text: item.text },
      ),
    ),
  );
  return parts.join('\n');
}

/**
 * Resiliently extracts `{ id -> ru }` translations from an LLM text response.
 * Handles reasoning `<think>...</think>` and `<|channel>thought...<channel|>` blocks,
 * markdown code fences, `{"translations": [...]}` objects, raw arrays, or `{"0": "..."}` maps.
 */
export function parseLlmTranslationJson(
  rawText: string,
  expectedIds: number[],
): Record<number, string> {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, '')
    .trim();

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
            : expectedIds[i];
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
