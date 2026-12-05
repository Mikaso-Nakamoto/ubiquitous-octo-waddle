import type { MergedCue, RawCaptionCue } from '../types/captions';

export interface MergeOptions {
  /** Maximum characters per merged cue before forcing a split */
  maxChars?: number;
  /** Maximum duration in ms for a single merged cue */
  maxDurationMs?: number;
  /** Pause gap (ms) between consecutive raw cues that triggers a split */
  maxGapMs?: number;
  /** Minimum chars before splitting on soft punctuation like comma/semicolon */
  softBreakMinChars?: number;
}

const DEFAULT_MERGE_OPTIONS: Required<MergeOptions> = {
  maxChars: 155,
  maxDurationMs: 7500,
  maxGapMs: 1100,
  softBreakMinChars: 95,
};

const ABBREVIATION_END =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Fig|Inc|Ltd|Corp)\.$/i;

const SENTENCE_END = /[.!?…]["')\]»”]*$/;
const SOFT_BREAK_END = /[,;:—–-]["')\]»”]*$/;

/**
 * Removes overlap when a YouTube rolling ASR cue repeats the tail of the previous cue.
 */
function appendWithoutOverlap(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const lowerExisting = existing.toLowerCase();
  const lowerIncoming = incoming.toLowerCase();

  // Exact suffix match (e.g., existing ends with incoming)
  if (lowerExisting.endsWith(lowerIncoming)) {
    return existing;
  }

  // Word-level prefix overlap check (up to 6 words)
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

function endsWithSentenceBoundary(text: string): boolean {
  if (!SENTENCE_END.test(text)) return false;
  if (ABBREVIATION_END.test(text)) return false;
  return true;
}

/**
 * Merges fragmented raw YouTube captions (especially ASR) into clean, complete
 * sentences with accurate start/end timestamps suitable for natural translation.
 */
export function mergeRawCuesIntoSentences(
  rawCues: RawCaptionCue[],
  options: MergeOptions = {},
): MergedCue[] {
  if (rawCues.length === 0) return [];

  const opts = { ...DEFAULT_MERGE_OPTIONS, ...options };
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
    const candidateText = appendWithoutOverlap(accText, cue.text);
    const candidateDurationMs = cue.endMs - accStartMs;

    const shouldSplitBefore =
      // Current accumulator already finishes a sentence
      endsWithSentenceBoundary(accText) ||
      // Noticeable speech pause
      gapMs >= opts.maxGapMs ||
      // Exceeds readable length or duration
      candidateText.length > opts.maxChars ||
      candidateDurationMs > opts.maxDurationMs ||
      // Soft break when already long enough
      (accText.length >= opts.softBreakMinChars && SOFT_BREAK_END.test(accText)) ||
      // Speaker change marker (e.g. "- Hello" or ">> Speaker:")
      /^(?:>>|- |— )/.test(cue.text);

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

  // Final pass: prevent tiny overlaps between consecutive merged cues
  for (let i = 0; i < merged.length - 1; i++) {
    const curr = merged[i];
    const next = merged[i + 1];
    if (curr.endMs > next.startMs) {
      curr.endMs = Math.max(curr.startMs + 200, next.startMs);
    }
  }

  return merged;
}
