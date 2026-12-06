/**
 * ASR mishearing recovery for proper nouns.
 *
 * YouTube auto-generated (ASR) captions routinely mishear brand names
 * (e.g. "Anthropic" → "entropic"/"Enthropic"). Both translation engines then
 * translate the literal English word ("энтропийный") because they have no idea
 * it was meant to be a company/product name.
 *
 * Strategy: harvest proper-noun candidates from the video title and channel name
 * (the one place the platform reliably spells brands correctly) and fuzzy-match
 * cue words back onto them. Applied to the *source* text, so it fixes every
 * provider at once (native LM Studio MT, Google Translate, any LLM).
 */

const MIN_TERM_LENGTH = 8;
const MIN_WORD_LENGTH = 6;
const MAX_EDIT_DISTANCE = 2;

/** Extracts long Latin tokens from title/channel strings as glossary candidates. */
export function extractGlossaryTerms(
  videoTitle?: string,
  channelName?: string,
): string[] {
  const text = `${videoTitle ?? ''} ${channelName ?? ''}`;
  const tokens = text.match(/[A-Za-z][A-Za-z0-9.&+'’-]*/g) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const raw of tokens) {
    const cleaned = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (cleaned.length < MIN_TERM_LENGTH) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    // Pronounce-comparison only — skip pure lowercase generic words that look
    // like plain dictionary words less than they look like brands: keep tokens
    // that at least start with a capital or are ALL-CAPS (names/brands) or
    // contain a digit (model names like "GPT4").
    const looksLikeName = /^[A-Z0-9]/.test(cleaned);
    if (!looksLikeName) continue;
    seen.add(lower);
    terms.push(cleaned);
  }

  return terms;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

/** Replaces fuzzy-misheard glossary terms inside a single text fragment. */
export function applyGlossaryToText(text: string, terms: string[]): string {
  if (terms.length === 0 || !text) return text;

  return text.replace(/[A-Za-z][A-Za-z'’-]{2,}/g, (word) => {
    if (word.length < MIN_WORD_LENGTH) return word;
    const lower = word.toLowerCase();

    for (const term of terms) {
      const tl = term.toLowerCase();
      if (lower === tl) return term; // normalize casing to the canonical brand spelling
      if (Math.abs(lower.length - tl.length) > MAX_EDIT_DISTANCE) continue;
      if (levenshtein(lower, tl) <= MAX_EDIT_DISTANCE) {
        return term;
      }
    }
    return word;
  });
}

/** Applies glossary correction to cue objects, preserving other fields. */
export function applyGlossaryToCues<T extends { text: string }>(
  cues: T[],
  terms: string[],
): T[] {
  if (terms.length === 0) return cues;
  return cues.map((cue) =>
    cue.text ? { ...cue, text: applyGlossaryToText(cue.text, terms) } : cue,
  );
}
