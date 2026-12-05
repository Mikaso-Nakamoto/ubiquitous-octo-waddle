import type { Json3Payload, Json3Segment, RawCaptionCue } from '../types/captions';

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

const ABBREVIATION_END =
  /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No|Fig|Inc|Ltd|Corp)\.$/i;

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => HTML_ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    });
}

export function cleanCaptionText(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits a single block of text on internal sentence boundaries (. ? ! …)
 * while preserving abbreviations (Dr., e.g., U.S.) and decimal numbers (3.14).
 */
export function splitSentencesPreservingAbbreviations(text: string): string[] {
  const clean = cleanCaptionText(text);
  if (!clean) return [];

  const parts: string[] = [];
  let start = 0;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch !== '.' && ch !== '?' && ch !== '!' && ch !== '…') continue;

    // Skip ellipsis sequences like "..."
    if (ch === '.' && (clean[i + 1] === '.' || clean[i - 1] === '.')) continue;

    // Skip decimal numbers like 3.14 or v0.1.1
    if (ch === '.' && /\d/.test(clean[i - 1] ?? '') && /\d/.test(clean[i + 1] ?? '')) {
      continue;
    }

    // Consume optional closing quote/bracket after punctuation
    let end = i + 1;
    while (end < clean.length && /["')\]»”]/.test(clean[end])) {
      end++;
    }

    // Must be followed by whitespace (not end of string, handled after loop)
    if (end >= clean.length || clean[end] !== ' ') continue;

    const candidate = clean.slice(start, end).trim();
    if (!candidate) continue;

    if (ch === '.' && ABBREVIATION_END.test(candidate)) {
      continue;
    }

    parts.push(candidate);
    start = end + 1;
    i = end;
  }

  const tail = clean.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }

  return parts;
}

/**
 * Uses per-word `segs[].tOffsetMs` (when provided by YouTube ASR) to split multi-sentence
 * json3 events with exact millisecond precision. Falls back to proportional splitting
 * when `tOffsetMs` is absent (manual caption tracks).
 */
function splitEventSegments(
  evStartMs: number,
  evEndMs: number,
  segs: Json3Segment[],
): RawCaptionCue[] {
  const hasOffsets = segs.some(
    (s) => typeof s.tOffsetMs === 'number' && s.tOffsetMs > 0,
  );

  if (hasOffsets) {
    // Build word tokens with monotonically non-decreasing startMs
    const tokens: Array<{ text: string; startMs: number }> = [];
    let lastOffsetMs = 0;
    for (const seg of segs) {
      const piece = cleanCaptionText(seg.utf8 ?? '');
      if (!piece) continue;
      if (typeof seg.tOffsetMs === 'number' && seg.tOffsetMs >= 0) {
        lastOffsetMs = Math.max(lastOffsetMs, Math.round(seg.tOffsetMs));
      }
      tokens.push({
        text: piece,
        startMs: evStartMs + lastOffsetMs,
      });
    }

    if (tokens.length === 0) return [];

    // Group tokens into sentence-bounded sub-cues using exact word timestamps
    const subCues: RawCaptionCue[] = [];
    let groupText = '';
    let groupStartMs = tokens[0].startMs;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      groupText = groupText ? `${groupText} ${tok.text}` : tok.text;

      const isEndOfSentence =
        /[.!?…]["')\]»”]*$/.test(tok.text) && !ABBREVIATION_END.test(groupText);

      if (isEndOfSentence && i + 1 < tokens.length) {
        const nextStartMs = Math.max(groupStartMs + 250, tokens[i + 1].startMs);
        subCues.push({
          startMs: groupStartMs,
          endMs: Math.min(evEndMs, nextStartMs),
          text: groupText.trim(),
        });
        groupText = '';
        groupStartMs = tokens[i + 1].startMs;
      }
    }

    if (groupText.trim()) {
      subCues.push({
        startMs: groupStartMs,
        endMs: Math.max(groupStartMs + 250, evEndMs),
        text: groupText.trim(),
      });
    }

    return subCues;
  }

  // No tOffsetMs (manual captions): split internal sentences proportionally by character length
  const fullText = cleanCaptionText(segs.map((s) => s.utf8 ?? '').join(''));
  if (!fullText) return [];

  const sentences = splitSentencesPreservingAbbreviations(fullText);
  if (sentences.length <= 1) {
    return [{ startMs: evStartMs, endMs: evEndMs, text: fullText }];
  }

  const totalChars = sentences.reduce((sum, s) => sum + s.length, 0);
  const totalDur = Math.max(300, evEndMs - evStartMs);
  const result: RawCaptionCue[] = [];
  let cursorMs = evStartMs;

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const isLast = i === sentences.length - 1;
    const sliceDur = isLast
      ? Math.max(250, evEndMs - cursorMs)
      : Math.max(250, Math.round((s.length / totalChars) * totalDur));
    const endMs = isLast ? Math.max(cursorMs + 250, evEndMs) : Math.min(evEndMs, cursorMs + sliceDur);

    result.push({ startMs: cursorMs, endMs, text: s });
    cursorMs = endMs;
  }

  return result;
}

/**
 * Parses YouTube timedtext payload in either json3 or XML/srv3 format into normalized RawCaptionCue[].
 */
export function parseTimedTextPayload(body: string): RawCaptionCue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Json3Payload;
      return parseJson3(parsed);
    } catch {
      return [];
    }
  }

  if (trimmed.startsWith('<')) {
    return parseXmlTimedText(trimmed);
  }

  return [];
}

export function parseJson3(payload: Json3Payload): RawCaptionCue[] {
  const events = payload.events;
  if (!Array.isArray(events) || events.length === 0) return [];

  const raw: RawCaptionCue[] = [];

  for (const ev of events) {
    if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;

    const joined = cleanCaptionText(ev.segs.map((s) => s.utf8 ?? '').join(''));
    if (!joined) continue;

    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const durationMs =
      typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0
        ? Math.round(ev.dDurationMs)
        : 2500;
    const endMs = startMs + durationMs;

    // Deduplicate rolling ASR repeats that start almost at the same time with identical text
    const prev = raw[raw.length - 1];
    if (prev && prev.text === joined && startMs - prev.startMs < 350) {
      prev.endMs = Math.max(prev.endMs, endMs);
      continue;
    }

    const parts = splitEventSegments(startMs, endMs, ev.segs);
    for (const part of parts) {
      raw.push(part);
    }
  }

  return normalizeRawCues(raw);
}

/**
 * Fallback parser for XML (<text start="1.2" dur="3.4">) and SRV3 (<p t="1200" d="3400"><s>...</s></p>) formats.
 */
export function parseXmlTimedText(xml: string): RawCaptionCue[] {
  const raw: RawCaptionCue[] = [];

  // Format 1: srv3 <p t="ms" d="ms">...</p>
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  while ((match = pRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const tMatch = /\bt="(\d+)"/.exec(attrs);
    if (!tMatch) continue;
    const dMatch = /\bd="(\d+)"/.exec(attrs);
    const startMs = Number(tMatch[1]);
    const durMs = dMatch ? Number(dMatch[1]) : 2500;
    const stripped = cleanCaptionText(inner.replace(/<[^>]+>/g, ''));
    if (!stripped) continue;
    const parts = splitEventSegments(startMs, startMs + Math.max(200, durMs), [
      { utf8: stripped },
    ]);
    raw.push(...parts);
  }

  if (raw.length > 0) {
    return normalizeRawCues(raw);
  }

  // Format 2: standard XML <text start="sec" dur="sec">...</text>
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  while ((match = textRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const startMatch = /\bstart="([\d.]+)"/.exec(attrs);
    if (!startMatch) continue;
    const durMatch = /\bdur="([\d.]+)"/.exec(attrs);
    const startMs = Math.round(parseFloat(startMatch[1]) * 1000);
    const durMs = durMatch ? Math.round(parseFloat(durMatch[1]) * 1000) : 2500;
    const stripped = cleanCaptionText(inner.replace(/<[^>]+>/g, ''));
    if (!stripped) continue;
    const parts = splitEventSegments(startMs, startMs + Math.max(200, durMs), [
      { utf8: stripped },
    ]);
    raw.push(...parts);
  }

  return normalizeRawCues(raw);
}

/**
 * Sorts cues by startMs and clamps excessive rolling-window overlaps (common in YouTube ASR where dDurationMs is ~5s even when next cue starts 1.5s later).
 */
export function normalizeRawCues(cues: RawCaptionCue[]): RawCaptionCue[] {
  if (cues.length === 0) return [];
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);

  const result: RawCaptionCue[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = { ...sorted[i] };
    const next = sorted[i + 1];

    if (next && next.startMs > curr.startMs && curr.endMs > next.startMs) {
      curr.endMs = next.startMs;
    }

    if (curr.endMs <= curr.startMs) {
      curr.endMs = curr.startMs + 250;
    }

    result.push(curr);
  }

  return result;
}
