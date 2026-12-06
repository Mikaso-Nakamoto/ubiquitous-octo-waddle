import type { MergedCue, RawCaptionCue } from '../types/captions';

export interface MergeOptions {
  /** Maximum characters per merged cue before forcing a split */
  maxChars?: number;
  /** Maximum duration in ms for a single merged cue */
  maxDurationMs?: number;
  /** Pause gap (ms) between consecutive raw cues that triggers a split (catches speaker cuts) */
  maxGapMs?: number;
  /** Minimum chars before splitting on soft punctuation like comma/semicolon */
  softBreakMinChars?: number;
  /** Extra linger ms allowed for short cues (<1.6s) ONLY into trailing silence */
  maxSilenceLingerMs?: number;
  /** Manual YouTube caption tracks already have clean timing; merge more conservatively */
  isManualTrack?: boolean;
}

const DEFAULT_ASR_OPTIONS: Required<Omit<MergeOptions, 'isManualTrack'>> = {
  maxChars: 88,
  maxDurationMs: 3800,
  maxGapMs: 520,
  softBreakMinChars: 56,
  maxSilenceLingerMs: 320,
};

const DEFAULT_MANUAL_OPTIONS: Required<Omit<MergeOptions, 'isManualTrack'>> = {
  maxChars: 84,
  maxDurationMs: 3600,
  maxGapMs: 420,
  softBreakMinChars: 54,
  maxSilenceLingerMs: 280,
};

const ABBREVIATION_END =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Fig|Inc|Ltd|Corp)\.$/i;

const SENTENCE_END = /[.!?…]["')\]»”]*$/;
const SOFT_BREAK_END = /[,;:—–-]["')\]»”]*$/;

/**
 * Computes comfortable Russian reading-speed character budget (~19 CPS Netflix/TED standard)
 * for a subtitle cue of `durationMs`.
 */
export function computeMaxRussianChars(durationMs: number): number {
  const sec = Math.max(0.8, durationMs / 1000);
  return Math.min(92, Math.max(28, Math.round(sec * 19)));
}

/**
 * Computes a short deterministic fingerprint for a cue timeline (count + timestamps + text)
 * so cached translations can never misalign after parser/segmentation updates.
 */
export function computeCuesFingerprint(cues: ReadonlyArray<Pick<MergedCue, 'startMs' | 'text'>>): string {
  let hash = 2166136261;
  const mix = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  };

  mix(`n=${cues.length}`);
  const step = Math.max(1, Math.floor(cues.length / 24));
  for (let i = 0; i < cues.length; i += step) {
    mix(`|${i}:${Math.round(cues[i].startMs / 100)}:${cues[i].text.slice(0, 24)}`);
  }
  if (cues.length > 0) {
    const last = cues[cues.length - 1];
    mix(`|last:${Math.round(last.startMs / 100)}:${last.text.slice(-24)}`);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Removes overlap when a YouTube rolling ASR cue repeats the tail of the previous cue.
 */
function appendWithoutOverlap(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const lowerExisting = existing.toLowerCase();
  const lowerIncoming = incoming.toLowerCase();

  if (lowerExisting.endsWith(lowerIncoming)) {
    return existing;
  }

  const existingWords = existing.split(/\s+/);
  const incomingWords = incoming.split(/\s+/);
  const maxCheck = Math.min(6, existingWords.length, incomingWords.length);

  for (let overlap = maxCheck; overlap >= 2; overlap--) {
    const tail = existingWords
      .slice(existingWords.length - overlap)
      .join(' ')
      .toLowerCase();
    const head = incomingWords.slice(0, overlap).join(' ').toLowerCase();
    if (tail === head) {
      const rest = incomingWords.slice(overlap).join(' ');
      return rest ? `${existing} ${rest}` : existing;
    }
  }

  return `${existing} ${incoming}`;
}

export function endsWithSentenceBoundary(text: string): boolean {
  if (!SENTENCE_END.test(text)) return false;
  if (ABBREVIATION_END.test(text)) return false;
  return true;
}

/**
 * Detects a short 1-3 word sentence-closing tail (like "home." or "every day.")
 * that should be absorbed into the preceding incomplete sentence instead of
 * starting the next subtitle with the last word of the previous sentence.
 */
function isShortSentenceClosingTail(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 26) return false;
  if (!endsWithSentenceBoundary(trimmed)) return false;
  const wordCount = trimmed.split(/\s+/).length;
  return wordCount <= 3;
}

/**
 * Merges fragmented raw YouTube captions into crisp, atomic, speaker-aligned sentences
 * with accurate start/end timestamps, orphan-tail absorption, and silence-only linger cap.
 */
export function mergeRawCuesIntoSentences(
  rawCues: RawCaptionCue[],
  options: MergeOptions = {},
): MergedCue[] {
  if (rawCues.length === 0) return [];

  const base = options.isManualTrack ? DEFAULT_MANUAL_OPTIONS : DEFAULT_ASR_OPTIONS;
  const opts = {
    maxChars: options.maxChars ?? base.maxChars,
    maxDurationMs: options.maxDurationMs ?? base.maxDurationMs,
    maxGapMs: options.maxGapMs ?? base.maxGapMs,
    softBreakMinChars: options.softBreakMinChars ?? base.softBreakMinChars,
    maxSilenceLingerMs: options.maxSilenceLingerMs ?? base.maxSilenceLingerMs,
  };

  const merged: MergedCue[] = [];

  let accStartMs = rawCues[0].startMs;
  let accEndMs = rawCues[0].endMs;
  let accText = rawCues[0].text;
  let nextId = 0;

  const flush = () => {
    const clean = accText.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    merged.push({
      id: nextId++,
      startMs: accStartMs,
      endMs: Math.max(accStartMs + 300, accEndMs),
      text: clean,
    });
  };

  for (let i = 1; i < rawCues.length; i++) {
    const cue = rawCues[i];
    const gapMs = cue.startMs - accEndMs;

    // Skip rolling-ASR duplicate tail cues (e.g. "...at Anthropic." immediately followed by "Anthropic.")
    const normAcc = accText.trim().toLowerCase();
    const normCue = cue.text.trim().toLowerCase();
    const normAccBare = normAcc.replace(/[.!?…]+$/, '');
    const normCueBare = normCue.replace(/[.!?…]+$/, '');
    const isExactTrailingDup =
      normCue.length > 0 &&
      gapMs <= 350 &&
      (normAcc === normCue || normAcc.endsWith(` ${normCue}`));
    const isBareTrailingDup =
      normCueBare.length > 0 &&
      gapMs <= 200 &&
      normCueBare.split(/\s+/).length <= 3 &&
      (normAccBare === normCueBare || normAccBare.endsWith(` ${normCueBare}`));
    if (isExactTrailingDup || isBareTrailingDup) {
      accEndMs = Math.max(accEndMs, cue.endMs);
      continue;
    }

    const candidateText = appendWithoutOverlap(accText, cue.text);
    const candidateDurationMs = cue.endMs - accStartMs;

    const accEndsSentence = endsWithSentenceBoundary(accText);
    const speakerMarker = /^(?:>>|- |— )/.test(cue.text);

    // Absorb orphan 1-3 word sentence tails (e.g. "home.") into the incomplete previous sentence
    // so the next subtitle never starts with the last word of the previous sentence.
    const absorbOrphanTail =
      !accEndsSentence &&
      !speakerMarker &&
      gapMs < opts.maxGapMs &&
      isShortSentenceClosingTail(cue.text) &&
      candidateDurationMs <= opts.maxDurationMs + 1300 &&
      candidateText.length <= opts.maxChars + 26;

    const shouldSplitBefore =
      accEndsSentence ||
      speakerMarker ||
      gapMs >= opts.maxGapMs ||
      (!absorbOrphanTail &&
        (candidateText.length > opts.maxChars ||
          candidateDurationMs > opts.maxDurationMs ||
          (accText.length >= opts.softBreakMinChars && SOFT_BREAK_END.test(accText))));

    if (shouldSplitBefore) {
      flush();
      accStartMs = cue.startMs;
      accEndMs = cue.endMs;
      accText = cue.text;
    } else {
      accText = candidateText;
      accEndMs = Math.max(accEndMs, cue.endMs);
    }
  }

  flush();

  // Final pass: clamp overlaps and apply silence-only linger cap for very short cues
  for (let i = 0; i < merged.length; i++) {
    const curr = merged[i];
    const next = merged[i + 1];

    if (next && curr.endMs > next.startMs) {
      curr.endMs = Math.max(curr.startMs + 200, next.startMs);
    }

    const dur = curr.endMs - curr.startMs;
    if (dur < 1600 && opts.maxSilenceLingerMs > 0) {
      const targetEnd = curr.endMs + opts.maxSilenceLingerMs;
      if (next) {
        const maxSafeEnd = next.startMs - 40;
        if (maxSafeEnd > curr.endMs) {
          curr.endMs = Math.min(targetEnd, maxSafeEnd);
        }
      } else {
        curr.endMs = targetEnd;
      }
    }
  }

  return merged;
}
