import { describe, expect, it } from 'vitest';
import { extractGtxText } from '../src/lib/providers/google-translate';

describe('extractGtxText (Google gtx one-shot lookups)', () => {
  it('joins multi-segment translations into a single string', () => {
    const json = [
      [
        ['Привет, ', 'Hello, ', null, null, 10],
        ['мир!', 'world!', null, null, 1],
      ],
      null,
      'en',
    ];
    expect(extractGtxText(json)).toBe('Привет, мир!');
  });

  it('tolerates missing or non-string segments by skipping them', () => {
    const json = [[['alpha ', null], null, ['beta', 'x'], [42]]];
    expect(extractGtxText(json)).toBe('alpha beta');
  });

  it('returns a single-element translation as-is', () => {
    expect(extractGtxText([[['кот', 'cat']]])).toBe('кот');
  });

  it('throws on a malformed response payload', () => {
    expect(() => extractGtxText({ error: 'nope' })).toThrow('Неожиданный формат');
    expect(() => extractGtxText([])).toThrow('Неожиданный формат');
    expect(() => extractGtxText(['not-an-array'])).toThrow('Неожиданный формат');
  });
});
