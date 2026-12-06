import { describe, expect, it } from 'vitest';
import {
  applyWindowTranslations,
  buildSentenceWindows,
  buildWindowChunks,
  splitTranslatedWindow,
} from '../src/lib/sentence-windows';
import type { MergedCue } from '../src/types/captions';

function cue(id: number, text: string, startMs = id * 1000, endMs = id * 1000 + 900): MergedCue {
  return { id, text, startMs, endMs };
}

describe('buildSentenceWindows', () => {
  it('groups cues until a sentence boundary', () => {
    const cues = [
      cue(0, 'Today we are going'),
      cue(1, 'to explore local models.'),
      cue(2, 'They run fast'),
      cue(3, 'on small GPUs!'),
    ];
    const windows = buildSentenceWindows(cues);
    expect(windows).toHaveLength(2);
    expect(windows[0]).toMatchObject({ id: 0, cueIds: [0, 1], text: 'Today we are going to explore local models.' });
    expect(windows[1]).toMatchObject({ id: 1, cueIds: [2, 3], text: 'They run fast on small GPUs!' });
  });

  it('flushes an unterminated tail as the final window', () => {
    const cues = [cue(0, 'This sentence never finishes'), cue(1, 'and neither does this one')];
    const windows = buildSentenceWindows(cues);
    expect(windows).toHaveLength(1);
    expect(windows[0].cueIds).toEqual([0, 1]);
  });

  it('forces a split once the window exceeds the character budget', () => {
    const cues = [
      cue(0, 'a'.repeat(150)),
      cue(1, 'b'.repeat(150)),
      cue(2, 'short one.'),
    ];
    const windows = buildSentenceWindows(cues, 260);
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows.map((w) => w.cueIds).flat()).toEqual([0, 1, 2]);
  });

  it('returns an empty array for no cues', () => {
    expect(buildSentenceWindows([])).toEqual([]);
  });
});

describe('splitTranslatedWindow', () => {
  it('allocates words proportionally to English source lengths', () => {
    const parts = splitTranslatedWindow('раз два три четыре пять шесть', [10, 10]);
    expect(parts[0]).toBe('раз два три');
    expect(parts[1]).toBe('четыре пять шесть');
  });

  it('gives the remainder to the last cue and keeps boundaries monotonic', () => {
    const parts = splitTranslatedWindow('а б в', [1, 1, 1]);
    expect(parts[0]).toBe('а');
    expect(parts[1]).toBe('б');
    expect(parts[2]).toBe('в');
  });

  it('puts everything on the only cue for a single-cue window', () => {
    expect(splitTranslatedWindow('привет мир', [42])).toEqual(['привет мир']);
  });

  it('returns empty strings for empty input text', () => {
    expect(splitTranslatedWindow('   ', [5, 5])).toEqual(['', '']);
  });

  it('never loses or duplicates words', () => {
    const ru = 'один два три четыре пять шесть семь восемь девять десять';
    const parts = splitTranslatedWindow(ru, [7, 13, 30]);
    expect(parts.join(' ')).toBe(ru);
  });
});

describe('buildWindowChunks', () => {
  it('packs whole windows until the cue target is reached', () => {
    const cues = [
      cue(0, 'one two.'),
      cue(1, 'three four.'),
      cue(2, 'five six.'),
      cue(3, 'seven eight.'),
      cue(4, 'nine ten.'),
    ];
    const windows = buildSentenceWindows(cues);
    const chunks = buildWindowChunks(windows, cues, 2);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks[1].chunkIndex).toBe(1);
    // every window lands wholly inside exactly one chunk
    const windowIds = chunks.flatMap((c) => c.windows.map((w) => w.id));
    expect(windowIds).toEqual([0, 1, 2, 3, 4]);
    for (const chunk of chunks) {
      expect(chunk.cues.length).toBe(chunk.windows.reduce((sum, w) => sum + w.cueIds.length, 0));
    }
  });

  it('keeps cues sorted by startMs inside each chunk', () => {
    const cues = [cue(0, 'a.', 0, 100), cue(1, 'b.', 100, 200)];
    const windows = buildSentenceWindows(cues);
    const chunks = buildWindowChunks(windows, cues, 5);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].startMs).toBe(0);
    expect(chunks[0].endMs).toBe(200);
  });
});

describe('applyWindowTranslations', () => {
  it('re-splits sentence translations back across cues', () => {
    const cues = [cue(0, 'Today we'), cue(1, 'are exploring local models.')];
    const windows = buildSentenceWindows(cues);
    const chunks = buildWindowChunks(windows, cues, 10);
    expect(chunks).toHaveLength(1);
    const applied = applyWindowTranslations(chunks[0], {
      0: 'сегодня мы изучаем локальные модели',
    });
    expect(applied).toBe(1);
    // cue0 covers 8/35 of the English chars -> 1 of 5 Russian words
    expect(cues[0].translatedText).toBe('сегодня');
    expect(cues[1].translatedText).toBe('мы изучаем локальные модели');
  });

  it('skips windows with missing translations and reports how many applied', () => {
    const cues = [cue(0, 'A complete sentence.'), cue(1, 'Another one.')];
    const windows = buildSentenceWindows(cues);
    const chunks = buildWindowChunks(windows, cues, 10);
    const applied = applyWindowTranslations(chunks[0], { 0: 'одно предложение' });
    expect(applied).toBe(1);
    expect(cues[0].translatedText).toBe('одно предложение');
    expect(cues[1].translatedText).toBeUndefined();
  });
});

describe('splitTranslatedWindow word guarantee', () => {
  it('never leaves a cue blank when words >= cues', () => {
    const ru = 'один два три четыре пять шесть';
    const parts = splitTranslatedWindow(ru, [100, 1, 1]);
    expect(parts.join(' ')).toBe(ru);
    for (const part of parts) {
      expect(part.length).toBeGreaterThan(0);
    }
  });
});
