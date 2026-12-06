import { describe, expect, it } from 'vitest';
import {
  computeCuesFingerprint,
  computeMaxRussianChars,
  mergeRawCuesIntoSentences,
} from '../src/lib/sentence-merger';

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

    const merged = mergeRawCuesIntoSentences(raw, { maxChars: 500, maxDurationMs: 6000 });
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('this is a really great example of streaming.');
  });

  it('applies silence-only linger cap without ever overlapping the next speaker', () => {
    const raw = [
      { startMs: 0, endMs: 1000, text: 'Short phrase.' },
      { startMs: 1200, endMs: 2500, text: 'Next speaker starts quickly.' },
      { startMs: 5000, endMs: 5900, text: 'Another short line.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw, { maxSilenceLingerMs: 320 });
    expect(merged).toHaveLength(3);
    // Clamped 40ms before next speaker (1200 - 40 = 1160)
    expect(merged[0].endMs).toBe(1160);
    // Trailing silence allows full +320ms linger (5900 + 320 = 6220)
    expect(merged[2].endMs).toBe(6220);
  });

  it('absorbs orphan 1-3 word sentence tails instead of stranding the last word on the next cue', () => {
    const raw = [
      {
        startMs: 112000,
        endMs: 115600,
        text: 'that are used by millions of people every day in schools, at work, and at',
      },
      { startMs: 115600, endMs: 116100, text: 'home.' },
      { startMs: 116100, endMs: 118500, text: 'Bridging the AI gap matters.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw, { isManualTrack: true, maxChars: 200, maxDurationMs: 6000 });
    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe(
      'that are used by millions of people every day in schools, at work, and at home.',
    );
    expect(merged[1].text).toBe('Bridging the AI gap matters.');
  });

  it('produces distinct fingerprints when cue boundaries change', () => {
    const fpA = computeCuesFingerprint([
      { startMs: 0, text: 'Hello world.' },
      { startMs: 2000, text: 'Second line.' },
    ]);
    const fpB = computeCuesFingerprint([
      { startMs: 0, text: 'Hello world. Second line.' },
    ]);
    expect(fpA).not.toBe(fpB);
  });

  it('computes CPS reading-speed Russian char budget sensibly', () => {
    expect(computeMaxRussianChars(1000)).toBe(28); // floor
    expect(computeMaxRussianChars(3000)).toBe(57); // ~19 chars/sec
    expect(computeMaxRussianChars(6000)).toBe(92); // ceiling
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

  it('drops immediate rolling-ASR duplicate tail cues while keeping intentional repeats after a pause', () => {
    const raw = [
      {
        startMs: 12000,
        endMs: 14900,
        text: "I'm Maggie Vo on the education research team at Anthropic.",
      },
      { startMs: 15000, endMs: 15400, text: 'Anthropic.' },
      { startMs: 17000, endMs: 17600, text: 'Yes.' },
      { startMs: 18200, endMs: 18800, text: 'Yes.' },
    ];

    const merged = mergeRawCuesIntoSentences(raw);
    expect(merged).toHaveLength(3);
    expect(merged[0].text).toBe(
      "I'm Maggie Vo on the education research team at Anthropic.",
    );
    expect(merged[0].endMs).toBe(15400);
    expect(merged[1].text).toBe('Yes.');
    expect(merged[2].text).toBe('Yes.');
  });
});
