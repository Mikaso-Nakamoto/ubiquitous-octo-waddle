import type { SummaryChapter, VideoSummary } from '../types/captions';

export const SUMMARY_JSON_SCHEMA = {
  name: 'video_summary',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      tldr: { type: 'string' },
      chapters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            timeSec: { type: 'integer' },
            title: { type: 'string' },
            bullet: { type: 'string' },
          },
          required: ['timeSec', 'title', 'bullet'],
          additionalProperties: false,
        },
      },
    },
    required: ['tldr', 'chapters'],
    additionalProperties: false,
  },
} as const;

export function formatTimestamp(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function parseTimestampToSec(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    const parts = trimmed.split(':').map((p) => Number(p));
    if (parts.every((n) => Number.isFinite(n))) {
      if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
      if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    }
  }
  return 0;
}

/**
 * Compresses full video cues into timestamped transcript blocks (`[MM:SS] ...`)
 * staying within `maxChars` so 40-minute+ videos fit cleanly into local 8GB VRAM context windows.
 */
export function buildTimestampedTranscript(
  cues: Array<{ startMs: number; endMs: number; text: string }>,
  maxChars = 13500,
): string {
  if (cues.length === 0) return '';

  // Group cues into ~30-second blocks with timestamps
  const blocks: Array<{ startSec: number; text: string }> = [];
  let currentStartSec = Math.floor(cues[0].startMs / 1000);
  let buf: string[] = [];

  for (const cue of cues) {
    const sec = Math.floor(cue.startMs / 1000);
    if (buf.length > 0 && sec - currentStartSec >= 30) {
      blocks.push({ startSec: currentStartSec, text: buf.join(' ') });
      currentStartSec = sec;
      buf = [];
    }
    buf.push(cue.text.trim());
  }
  if (buf.length > 0) {
    blocks.push({ startSec: currentStartSec, text: buf.join(' ') });
  }

  const formatted = blocks.map((b) => `[${formatTimestamp(b.startSec)}] ${b.text}`);
  const full = formatted.join('\n');
  if (full.length <= maxChars) return full;

  // Evenly distribute character budget across all blocks so chapters span the entire video
  const budgetPerBlock = Math.max(
    80,
    Math.floor(maxChars / Math.max(1, blocks.length)) - 12,
  );
  const compressed: string[] = [];
  let total = 0;

  // If even at 80 chars/block it's too long (e.g. 3-hour podcast), sample evenly
  const step =
    blocks.length * (budgetPerBlock + 12) > maxChars
      ? Math.ceil((blocks.length * 110) / maxChars)
      : 1;

  for (let i = 0; i < blocks.length; i += step) {
    const b = blocks[i];
    const snippet =
      b.text.length > budgetPerBlock
        ? `${b.text.slice(0, budgetPerBlock - 1).trimEnd()}…`
        : b.text;
    const line = `[${formatTimestamp(b.startSec)}] ${snippet}`;
    if (total + line.length + 1 > maxChars) break;
    compressed.push(line);
    total += line.length + 1;
  }

  return compressed.join('\n');
}

export function buildSummarySystemPrompt(): string {
  return [
    'You are an expert Russian editor creating concise, structured YouTube video summaries from timestamped English transcripts.',
    'Rules:',
    '1. Write everything in crisp, natural Russian (keep standard IT/tech/brand terms accurate).',
    '2. "tldr": 2-3 clear sentences capturing the core idea and practical takeaway of the video.',
    '3. "chapters": 4 to 8 chronological key sections covering the whole video.',
    '   - "timeSec": exact integer start time in seconds derived from the [MM:SS] timestamps in the transcript.',
    '   - "title": short crisp chapter heading (3-6 words).',
    '   - "bullet": 1 concise sentence explaining the concrete point or insight (no fluff).',
    '4. Output ONLY valid JSON: {"tldr":"...","chapters":[{"timeSec":0,"title":"...","bullet":"..."}]}.',
  ].join('\n');
}

export function buildSummaryUserPrompt(
  videoTitle: string,
  channelName: string,
  transcript: string,
): string {
  const lines: string[] = [];
  if (videoTitle.trim()) lines.push(`Video title: ${videoTitle.trim()}`);
  if (channelName.trim()) lines.push(`Channel: ${channelName.trim()}`);
  lines.push('Timestamped transcript:');
  lines.push(transcript);
  return lines.join('\n');
}

export function parseSummaryJson(rawText: string): {
  tldr: string;
  chapters: SummaryChapter[];
} {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, '')
    .trim();

  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fence) cleaned = fence[1].trim();

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Модель вернула конспект не в формате JSON');
  }

  const obj = parsed as Record<string, unknown>;
  const tldr =
    typeof obj.tldr === 'string'
      ? obj.tldr.trim()
      : typeof obj.summary === 'string'
        ? obj.summary.trim()
        : '';

  const rawChapters = Array.isArray(obj.chapters)
    ? obj.chapters
    : Array.isArray(obj.sections)
      ? obj.sections
      : [];

  const chapters: SummaryChapter[] = [];
  for (const item of rawChapters) {
    if (!item || typeof item !== 'object') continue;
    const ch = item as Record<string, unknown>;
    const timeSec = parseTimestampToSec(ch.timeSec ?? ch.time ?? ch.timestamp ?? 0);
    const title = typeof ch.title === 'string' ? ch.title.trim() : '';
    const bullet =
      typeof ch.bullet === 'string'
        ? ch.bullet.trim()
        : typeof ch.summary === 'string'
          ? ch.summary.trim()
          : '';
    if (title || bullet) {
      chapters.push({
        timeSec,
        title: title || formatTimestamp(timeSec),
        bullet,
      });
    }
  }

  chapters.sort((a, b) => a.timeSec - b.timeSec);

  if (!tldr && chapters.length === 0) {
    throw new Error('Модель вернула пустой конспект');
  }

  return { tldr, chapters };
}

export function formatSummaryMarkdown(
  summary: VideoSummary,
  videoTitle: string,
  videoUrl?: string,
): string {
  const lines: string[] = [];
  lines.push(`# ${videoTitle || 'Конспект видео'}`);
  if (videoUrl) lines.push(videoUrl);
  lines.push('');
  if (summary.tldr) {
    lines.push('## Главное');
    lines.push(summary.tldr);
    lines.push('');
  }
  if (summary.chapters.length > 0) {
    lines.push('## Таймкоды');
    for (const ch of summary.chapters) {
      const ts = formatTimestamp(ch.timeSec);
      const link = videoUrl
        ? `[${ts}](${videoUrl.split('&t=')[0]}&t=${ch.timeSec}s)`
        : `**${ts}**`;
      lines.push(`- ${link} **${ch.title}** — ${ch.bullet}`);
    }
  }
  return lines.join('\n');
}
