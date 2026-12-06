import { describe, expect, it } from 'vitest';
import { computeWordTimings, currentWordIndex } from '../src/lib/word-timing';

describe('computeWordTimings', () => {
  it('tiles the cue window contiguously and monotonically', () => {
    const t = computeWordTimings('one two three', 1000, 4000);
    expect(t).toHaveLength(3);
    expect(t[0].startMs).toBe(1000);
    expect(t[t.length - 1].endMs).toBeCloseTo(4000, 5);
    for (let i = 1; i < t.length; i++) {
      expect(t[i].startMs).toBeCloseTo(t[i - 1].endMs, 5);
      expect(t[i].endMs).toBeGreaterThan(t[i].startMs);
    }
  });

  it('gives longer words a proportionally longer slot', () => {
    const t = computeWordTimings('a magnificent elephant', 0, 3000);
    const short = t[0].endMs - t[0].startMs;
    const long = t[1].endMs - t[1].startMs;
    expect(long).toBeGreaterThan(short);
  });

  it('returns an empty array for empty text or inverted window', () => {
    expect(computeWordTimings('', 0, 1000)).toEqual([]);
    expect(computeWordTimings('hello', 1000, 1000)).toEqual([]);
  });
});

describe('currentWordIndex', () => {
  const t = computeWordTimings('alpha beta gamma delta', 0, 4000);

  it('returns -1 before the first word and after the last word', () => {
    expect(currentWordIndex(t, -1)).toBe(-1);
    expect(currentWordIndex(t, 4000)).toBe(-1);
    expect(currentWordIndex(t, 4999)).toBe(-1);
  });

  it('finds the word containing the timestamp', () => {
    expect(currentWordIndex(t, 0)).toBe(0);
    expect(currentWordIndex(t, 3999)).toBe(3);
    for (let i = 0; i < t.length; i++) {
      expect(currentWordIndex(t, t[i].startMs + 1)).toBe(i);
    }
  });

  it('handles empty timings', () => {
    expect(currentWordIndex([], 100)).toBe(-1);
  });
});
