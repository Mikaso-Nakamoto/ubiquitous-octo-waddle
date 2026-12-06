/**
 * Estimates per-word timings for a caption line by distributing the cue's time
 * window proportionally to word lengths. YouTube captions carry no word-level
 * timestamps in json3 (only coarse per-segment offsets), so char-proportional
 * pacing is the best deterministic approximation — it is monotonic, never
 * overlapping, and close to real speech pacing because word length correlates
 * with pronunciation time.
 */
export interface WordTiming {
  index: number;
  startMs: number;
  endMs: number;
}

export function computeWordTimings(
  text: string,
  startMs: number,
  endMs: number,
): WordTiming[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || endMs <= startMs) return [];

  // Weight each word by its character count plus the trailing space share,
  // so longer words linger proportionally longer on screen.
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const dur = endMs - startMs;

  const timings: WordTiming[] = [];
  let cursor = startMs;
  for (let i = 0; i < words.length; i++) {
    const span = (weights[i] / total) * dur;
    timings.push({ index: i, startMs: cursor, endMs: cursor + span });
    cursor += span;
  }
  return timings;
}

/**
 * Index of the word being spoken at `timeMs`, or -1 when before the first word /
 * after the last word's end. Words tile the window contiguously,
 * so there are no gaps — the result is always a word inside the window or -1.
 */
export function currentWordIndex(
  timings: ReadonlyArray<Pick<WordTiming, 'startMs' | 'endMs'>>,
  timeMs: number,
): number {
  if (timings.length === 0) return -1;
  if (timeMs < timings[0].startMs || timeMs >= timings[timings.length - 1].endMs) {
    return -1;
  }
  let lo = 0;
  let hi = timings.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (timeMs < timings[mid].startMs) {
      hi = mid - 1;
    } else if (timeMs >= timings[mid].endMs) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}
