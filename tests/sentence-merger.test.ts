import { describe, expect, it } from 'vitest';
import { mergeRawCuesIntoSentences } from '../src/lib/sentence-merger';

describe('sentence-merger', () => {
  it('merges fragmented cues into complete sentences and splits at sentence boundaries', () => {
    const raw = [
      { startMs: 0, endMs: 1000, text: 'Today we are going' },
      { startMs: 1000, endMs: 2200, text: 'to explore local models.' },
      { startMs: 2200, endMs: 3400, text: 'They run fast' },
      { startMs: 3400, endMs: 4800, text: 'on 8GB GPUs!' },
    ];

    const merged = mergeRawCuesIntoSentences(raw);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      id: 0,
      startMs: 0,
      endMs: 2200,
      text: 'Today we are going to explore local models.',
    });
    expect(merged[1]).toMatchObject({
      id: 1,
      startMs: 2200,
      endMs: 4800,
      text: 'They run fast on 8GB GPUs!',
    });
  });

  it('does not split prematurely on common abbreviations like Dr. or e.g.', () => {
    const raw = [
      { startMs: 0, endMs: 1200, text: 'As Dr.' },
      { startMs: 1200, endMs: 2800, text: 'Smith explained earlier.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('As Dr. Smith explained earlier.');
  });

  it('splits unpunctuated ASR cues on long pauses and maxChars limits', () => {
    const raw = [
      { startMs: 0, endMs: 1500, text: 'first thought without punctuation' },
      { startMs: 3200, endMs: 4800, text: 'after a clear pause we continue' },
    ];

    const merged = mergeRawCuesIntoSentences(raw, { maxGapMs: 1100 });
    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe('first thought without punctuation');
    expect(merged[1].text).toBe('after a clear pause we continue');
  });

  it('deduplicates overlapping rolling ASR tail/head words', () => {
    const raw = [
      { startMs: 0, endMs: 1500, text: 'this is a really great example' },
      { startMs: 1500, endMs: 3000, text: 'really great example of streaming.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('this is a really great example of streaming.');
  });

  it('splits on speaker change markers', () => {
    const raw = [
      { startMs: 0, endMs: 1200, text: 'How does it work' },
      { startMs: 1300, endMs: 2500, text: '>> It intercepts timedtext.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw);
    expect(merged).toHaveLength(2);
    expect(merged[1].text).toBe('>> It intercepts timedtext.');
  });
});
