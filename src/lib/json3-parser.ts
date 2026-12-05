import type { Json3Payload, RawCaptionCue } from '../types/captions';

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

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

    // Combine segment strings for this event
    const joined = ev.segs.map((s) => s.utf8 ?? '').join('');
    const text = cleanCaptionText(joined);
    if (!text) continue;

    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const durationMs =
      typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0
        ? Math.round(ev.dDurationMs)
        : 2500;
    const endMs = startMs + durationMs;

    // Deduplicate rolling ASR repeats that start almost at the same time with identical text
    const prev = raw[raw.length - 1];
    if (prev && prev.text === text && startMs - prev.startMs < 350) {
      prev.endMs = Math.max(prev.endMs, endMs);
      continue;
    }

    raw.push({ startMs, endMs, text });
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
    raw.push({
      startMs,
      endMs: startMs + Math.max(200, durMs),
      text: stripped,
    });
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
    raw.push({
      startMs,
      endMs: startMs + Math.max(200, durMs),
      text: stripped,
    });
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

    // If next cue starts before current ends, trim current end to next.startMs
    // (preserves clean sequential timeline for YouTube's overlapping ASR windows)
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
