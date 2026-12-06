import type { MergedCue, SubtitleChunk } from '../types/captions';
import { endsWithSentenceBoundary } from './sentence-merger';

/**
 * Translation unit = a whole English sentence spanning one or more display cues.
 * The provider always sees complete sentences, so Russian endings, gender and
 * number agreement are produced with full context. The translated sentence is
 * then deterministically re-split across the original cues for on-screen timing.
 */
export interface SentenceWindow {
  /** Global window index (stable for a given MergedCue[] array) */
  id: number;
  /** Constituent cue ids, in time order */
  cueIds: number[];
  /** Full sentence text (cues joined) */
  text: string;
  startMs: number;
  endMs: number;
}

export interface WindowChunk extends SubtitleChunk {
  /** Translation units packed into this chunk */
  windows: SentenceWindow[];
}

const DEFAULT_MAX_WINDOW_CHARS = 260;

/** Groups consecutive cues into whole-sentence translation windows. */
export function buildSentenceWindows(
  cues: MergedCue[],
  maxWindowChars: number = DEFAULT_MAX_WINDOW_CHARS,
): SentenceWindow[] {
  const windows: SentenceWindow[] = [];
  let acc: MergedCue[] = [];
  let accLen = 0;

  const flush = () => {
    if (acc.length === 0) return;
    windows.push({
      id: windows.length,
      cueIds: acc.map((c) => c.id),
      text: acc
        .map((c) => c.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
      startMs: acc[0].startMs,
      endMs: acc[acc.length - 1].endMs,
    });
    acc = [];
    accLen = 0;
  };

  for (const cue of cues) {
    acc.push(cue);
    accLen += cue.text.length + 1;
    if (endsWithSentenceBoundary(cue.text) || accLen >= maxWindowChars) {
      flush();
    }
  }
  flush();

  return windows;
}

/**
 * Packs sentence windows into translation chunks. A window is never split
 * across chunks, and every cue of a window lands in the same chunk, so a
 * single provider call always covers whole sentences.
 */
export function buildWindowChunks(
  windows: SentenceWindow[],
  cues: MergedCue[],
  targetCuesPerChunk: number,
): WindowChunk[] {
  const chunks: WindowChunk[] = [];
  const cueById = new Map(cues.map((c) => [c.id, c]));
  const target = Math.max(1, Math.floor(targetCuesPerChunk));

  let windowAcc: SentenceWindow[] = [];
  let cueCount = 0;

  const flush = () => {
    if (windowAcc.length === 0) return;
    const chunkCues: MergedCue[] = [];
    for (const w of windowAcc) {
      for (const id of w.cueIds) {
        const cue = cueById.get(id);
        if (cue) chunkCues.push(cue);
      }
    }
    chunkCues.sort((a, b) => a.startMs - b.startMs || a.id - b.id);
    chunks.push({
      chunkIndex: chunks.length,
      startMs: chunkCues[0]?.startMs ?? 0,
      endMs: chunkCues[chunkCues.length - 1]?.endMs ?? 0,
      cues: chunkCues,
      windows: windowAcc,
    });
    windowAcc = [];
    cueCount = 0;
  };

  for (const w of windows) {
    windowAcc.push(w);
    cueCount += w.cueIds.length;
    if (cueCount >= target) flush();
  }
  flush();

  return chunks;
}

/**
 * Re-splits a translated sentence across its original cues, allocating words
 * proportionally to each cue's English source length. Word boundaries are
 * monotonic non-decreasing and the last cue receives the remainder, so no
 * word is lost or duplicated.
 */
export function splitTranslatedWindow(
  ruText: string,
  enCharLengths: number[],
): string[] {
  const n = enCharLengths.length;
  if (n === 0) return [];

  const words = ruText.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return Array.from({ length: n }, () => '');

  const totalEn = enCharLengths.reduce((sum, x) => sum + Math.max(0, x), 0);
  if (totalEn === 0) {
    // Degenerate: put everything on the last cue so nothing is lost
    return [...Array.from({ length: n - 1 }, () => ''), words.join(' ')];
  }

  // Proportional boundaries; when there are at least as many words as cues, clamp every
  // boundary so each cue keeps at least one word (order preserved, nothing reordered).
  const forceAtLeastOne = words.length >= n;
  const result: string[] = [];
  let prevIdx = 0;
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    acc += Math.max(0, enCharLengths[i]);
    const raw = Math.round((acc / totalEn) * words.length);
    let boundary = Math.max(prevIdx, Math.min(words.length, raw));
    if (forceAtLeastOne) {
      const upper = words.length - (n - 1 - i); // leave >=1 word for each remaining cue
      boundary = Math.max(prevIdx + 1, Math.min(boundary, upper));
    }
    result.push(words.slice(prevIdx, boundary).join(' '));
    prevIdx = boundary;
  }
  result.push(words.slice(prevIdx).join(' '));
  return result;
}

/**
 * Applies provider translations (keyed by window id) to the chunk's cues by
 * re-splitting each translated sentence across its constituent cues.
 * Returns the number of windows successfully applied.
 */
export function applyWindowTranslations(
  chunk: Pick<WindowChunk, 'cues' | 'windows'>,
  translations: Record<number, string>,
): number {
  const cueById = new Map(chunk.cues.map((c) => [c.id, c]));
  let applied = 0;

  for (const w of chunk.windows ?? []) {
    const tr = translations[w.id];
    if (typeof tr !== 'string' || !tr.trim()) continue;

    const enLengths = w.cueIds.map((id) => cueById.get(id)?.text.length ?? 0);
    const parts = splitTranslatedWindow(tr, enLengths);
    w.cueIds.forEach((id, i) => {
      const cue = cueById.get(id);
      if (cue && parts[i]) {
        cue.translatedText = parts[i];
      }
    });
    applied += 1;
  }

  return applied;
}
