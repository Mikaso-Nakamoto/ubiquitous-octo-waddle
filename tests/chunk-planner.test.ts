import { describe, expect, it } from 'vitest';
import { batchLimitsForProvider, planBatches } from '../src/lib/chunk-planner';

describe('planBatches', () => {
  it('не превышает лимит по количеству', () => {
    const items = Array.from({ length: 90 }, (_, i) => ({ id: i, text: 'hello' }));
    const batches = planBatches(items, 40, 3500);
    expect(batches.map((b) => b.length)).toEqual([40, 40, 10]);
  });
  it('не превышает лимит по символам и не теряет элементы', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ id: i, text: 'x'.repeat(1000) }));
    const batches = planBatches(items, 40, 3500);
    expect(batches.flat()).toHaveLength(10);
    for (const b of batches) expect(b.reduce((n, i) => n + i.text.length, 0)).toBeLessThanOrEqual(4000);
  });
  it('лимиты зависят от провайдера: Google — редко и по одному, локальная LLM — мелко', () => {
    const google = batchLimitsForProvider('google');
    const lmstudio = batchLimitsForProvider('lmstudio');
    const openai = batchLimitsForProvider('openai');
    expect(google.concurrency).toBe(1);
    expect(lmstudio.maxChars).toBeLessThan(google.maxChars);
    expect(lmstudio.maxItems).toBeLessThan(google.maxItems);
    expect(openai.concurrency).toBeGreaterThan(1);
  });
  it('один огромный элемент остаётся отдельным батчем', () => {
    const batches = planBatches([{ id: 0, text: 'x'.repeat(9000) }], 40, 3500);
    expect(batches).toHaveLength(1);
  });
});
