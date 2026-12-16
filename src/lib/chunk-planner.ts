export interface BatchItem {
  id: number;
  text: string;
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
