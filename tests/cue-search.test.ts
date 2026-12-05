import { describe, expect, it } from 'vitest';
import { findActiveCue, getActiveSubtitleSegment } from '../src/lib/cue-search';
import type { MergedCue } from '../src/types/captions';

const sampleCues: MergedCue[] = [
  { id: 0, startMs: 1000, endMs: 3000, text: 'One', translatedText: 'Раз' },
  { id: 1, startMs: 4000, endMs: 7000, text: 'Two', translatedText: 'Два' },
  { id: 2, startMs: 7000, endMs: 10000, text: 'Three', translatedText: 'Три' },
];

describe('cue-search', () => {
  it('finds active cue with binary search and returns null in silent gaps', () => {
    expect(findActiveCue(sampleCues, 500)).toBeNull();
    expect(findActiveCue(sampleCues, 1000)?.id).toBe(0);
    expect(findActiveCue(sampleCues, 2999)?.id).toBe(0);
    expect(findActiveCue(sampleCues, 3500)).toBeNull();
    expect(findActiveCue(sampleCues, 4500)?.id).toBe(1);
    expect(findActiveCue(sampleCues, 7000)?.id).toBe(2);
    expect(findActiveCue(sampleCues, 10500)).toBeNull();
  });

  it('splits long Russian subtitles into 2 balanced halves proportionally by time', () => {
    const longCue: MergedCue = {
      id: 5,
      startMs: 10000,
      endMs: 16000,
      text: 'A very long sentence in English.',
      translatedText:
        'Это достаточно длинное предложение на русском языке, которое удобнее показать в два этапа, чтобы оно красиво поместилось в две строки.',
    };

    const first = getActiveSubtitleSegment(longCue, 11000);
    const second = getActiveSubtitleSegment(longCue, 15000);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first!.subIndex).toBe(0);
    expect(second!.subIndex).toBe(1);
    expect(first!.text.length).toBeLessThan(longCue.translatedText!.length);
    expect(`${first!.text} ${second!.text}`).toBe(longCue.translatedText);
  });

  it('keeps normal-length subtitles unsplit', () => {
    const shortCue = sampleCues[0];
    expect(getActiveSubtitleSegment(shortCue, 1500)).toEqual({
      cueId: 0,
      subIndex: 0,
      text: 'Раз',
    });
  });
});
