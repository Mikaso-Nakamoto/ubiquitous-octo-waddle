import type { ProviderId } from '../types/settings';

export interface BatchItem {
  id: number;
  text: string;
}

export interface BatchLimits {
  maxItems: number;
  maxChars: number;
  /** Сколько батчей можно держать в полёте одновременно */
  concurrency: number;
}

/**
 * Структура подачи зависит от провайдера:
 * - Google: редкие большие запросы (бесплатный endpoint режет за частоту, а не за размер);
 *   параллелизм бессмыслен — в фоне стоит последовательная очередь с паузами.
 * - Локальная LLM: маленькие батчи (модель генерирует мало за раз, прогресс виден сразу,
 *   ошибка в одном батче не хоронит страницу), пара запросов в полёте.
 * - Облачные LLM: средние батчи и заметный параллелизм.
 */
export function batchLimitsForProvider(provider: ProviderId): BatchLimits {
  switch (provider) {
    case 'google':
      return { maxItems: 30, maxChars: 2500, concurrency: 1 };
    case 'lmstudio':
      return { maxItems: 8, maxChars: 1200, concurrency: 2 };
    case 'openai':
    case 'gemini':
      return { maxItems: 16, maxChars: 2000, concurrency: 3 };
  }
}

/**
 * Режем список текстовых узлов на батчи.
 * Google gtx плохо держит >~4500 символов в одном запросе, LLM — большие JSON
 * начинают сдвигать id. 3500 симв. / 40 узлов — консервативный общий лимит.
 */
export function planBatches(
  items: BatchItem[],
  maxItems = 40,
  maxChars = 3500,
): BatchItem[][] {
  const batches: BatchItem[][] = [];
  let current: BatchItem[] = [];
  let currentChars = 0;

  for (const item of items) {
    const len = item.text.length;
    const wouldOverflow =
      current.length > 0 && (current.length >= maxItems || currentChars + len > maxChars);
    if (wouldOverflow) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += len;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
