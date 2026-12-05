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
}

const DEFAULT_MERGE_OPTIONS: Required<MergeOptions> = {
  maxChars: 92,
  maxDurationMs: 4400,
  maxGapMs: 580,
  softBreakMinChars: 58,
  maxSilenceLingerMs: 350,
};

const ABBREVIATION_END =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Fig|Inc|Ltd|Corp)\.$/i;

const SENTENCE_END = /[.!?…]["')\]»”]*$/;
const SOFT_BREAK_END = /[,;:—–-]["')\]»”]*$/;

/**
 * Computes comfortable Russian reading-speed character budget (~19 CPS Netflix/TED standard)
 * for a subtitle cue of `durationMs` so LLM translations stay readable at 1x without lagging.
 */
export function computeMaxRussianChars(durationMs: number): number {
  const sec = Math.max(0.8, durationMs / 1000);
  return Math.min(92, Math.max(28, Math.round(sec * 19)));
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

function endsWithSentenceBoundary(text: string): boolean {
  if (!SENTENCE_END.test(text)) return false;
  if (ABBREVIATION_END.test(text)) return false;
  return true;
}

/**
 * Merges fragmented raw YouTube captions into crisp, atomic, speaker-aligned sentences
 * with accurate start/end timestamps and silence-only linger cap.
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
      endsWithSentenceBoundary(accText) ||
      gapMs >= opts.maxGapMs ||
      candidateText.length > opts.maxChars ||
      candidateDurationMs > opts.maxDurationMs ||
      (accText.length >= opts.softBreakMinChars && SOFT_BREAK_END.test(accText)) ||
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
        // Strictly stop 40ms before the next speaker starts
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
