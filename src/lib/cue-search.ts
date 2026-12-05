import type { MergedCue } from '../types/captions';

export interface ActiveSubtitleDisplay {
  cueId: number;
  subIndex: number;
  text: string;
}

/**
 * O(log N) binary search for the cue active at `timeMs`.
 * Returns null when inside a silent gap between cues.
 */
export function findActiveCue(cues: MergedCue[], timeMs: number): MergedCue | null {
  if (cues.length === 0) return null;

  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startMs <= timeMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return null;
  const cue = cues[candidate];
  if (timeMs >= cue.startMs && timeMs <= cue.endMs) {
    return cue;
  }
  return null;
}

/**
 * Splits a long Russian translation into 2 balanced sub-parts when it exceeds
 * comfortable 2-line reading length, distributing time proportionally by character count.
 */
export function getActiveSubtitleSegment(
  cue: MergedCue,
  timeMs: number,
  maxSingleScreenChars = 118,
): ActiveSubtitleDisplay | null {
  const text = cue.translatedText?.trim();
  if (!text) return null;

  const durationMs = cue.endMs - cue.startMs;
  if (text.length <= maxSingleScreenChars || durationMs < 2600) {
    return { cueId: cue.id, subIndex: 0, text };
  }

  const splitIdx = findBestSplitIndex(text);
  if (splitIdx <= 0 || splitIdx >= text.length - 1) {
    return { cueId: cue.id, subIndex: 0, text };
  }

  const firstPart = text.slice(0, splitIdx).trim();
  const secondPart = text.slice(splitIdx).trim();
  if (!firstPart || !secondPart) {
    return { cueId: cue.id, subIndex: 0, text };
  }

  const ratio = Math.min(0.7, Math.max(0.3, firstPart.length / (firstPart.length + secondPart.length)));
  const splitTimeMs = cue.startMs + Math.round(durationMs * ratio);

  if (timeMs < splitTimeMs) {
    return { cueId: cue.id, subIndex: 0, text: firstPart };
  }
  return { cueId: cue.id, subIndex: 1, text: secondPart };
}

function findBestSplitIndex(text: string): number {
  const mid = Math.floor(text.length / 2);
  const windowStart = Math.floor(text.length * 0.32);
  const windowEnd = Math.floor(text.length * 0.68);

  // 1. Prefer sentence-end punctuation near the middle
  let bestPunct = -1;
  let bestPunctDist = Infinity;
  for (let i = windowStart; i <= windowEnd; i++) {
    const ch = text[i];
    if ((ch === '.' || ch === '!' || ch === '?' || ch === ';' || ch === ',') && text[i + 1] === ' ') {
      const dist = Math.abs(i - mid);
      // Slight preference for strong punctuation over comma
      const weight = ch === ',' ? dist + 6 : dist;
      if (weight < bestPunctDist) {
        bestPunctDist = weight;
        bestPunct = i + 1;
      }
    }
  }
  if (bestPunct !== -1) return bestPunct;

  // 2. Fallback to nearest whitespace to the center
  let bestSpace = -1;
  let bestSpaceDist = Infinity;
  for (let i = windowStart; i <= windowEnd; i++) {
    if (text[i] === ' ') {
      const dist = Math.abs(i - mid);
      if (dist < bestSpaceDist) {
        bestSpaceDist = dist;
        bestSpace = i;
      }
    }
  }

  return bestSpace;
}
