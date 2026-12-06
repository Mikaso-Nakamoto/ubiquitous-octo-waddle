import type { MergedCue, SummaryChapter, VideoSummary } from '../types/captions';

export function formatTimestamp(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseTimestampToSec(raw: unknown, maxDurationSec?: number): number {
  let sec = 0;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    sec = Math.max(0, Math.round(raw));
    // Guard against small LLMs dropping the colon in MM:SS (e.g. "03:04" -> integer 304 on a 261s video)
    if (maxDurationSec && maxDurationSec > 0 && sec > maxDurationSec) {
      const mm = Math.floor(sec / 100);
      const ss = sec % 100;
      if (ss < 60) {
        const decoded = mm * 60 + ss;
        if (decoded <= maxDurationSec) {
          sec = decoded;
        }
      }
    }
  } else if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/^\[|\]$/g, '');
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
      return parseTimestampToSec(Number(cleaned), maxDurationSec);
    }
    const parts = cleaned.split(':').map((p) => Number(p));
    if (parts.every((n) => Number.isFinite(n))) {
      if (parts.length === 2) sec = Math.max(0, parts[0] * 60 + parts[1]);
      else if (parts.length === 3) sec = Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    }
  }

  if (maxDurationSec && maxDurationSec > 0 && sec > maxDurationSec) {
    sec = maxDurationSec;
  }
  return sec;
}

/**
 * Builds a compact timestamped transcript (grouped into ~30s blocks) sized to fit comfortably
 * within an 8GB VRAM local model's context window (default 13,500 chars ≈ 3,500 tokens).
 */
export function buildTimestampedTranscript(
  cues: Array<{ startMs: number; endMs: number; text: string }>,
  maxChars = 13500,
): string {
  if (cues.length === 0) return '';

  const blocks: Array<{ startSec: number; text: string }> = [];
  let curStartSec = Math.floor(cues[0].startMs / 1000);
  let curTexts: string[] = [];

  for (const cue of cues) {
    const sec = Math.floor(cue.startMs / 1000);
    if (sec - curStartSec >= 30 && curTexts.length > 0) {
      blocks.push({ startSec: curStartSec, text: curTexts.join(' ') });
      curStartSec = sec;
      curTexts = [];
    }
    const clean = cue.text.trim();
    if (clean) curTexts.push(clean);
  }
  if (curTexts.length > 0) {
    blocks.push({ startSec: curStartSec, text: curTexts.join(' ') });
  }

  const lines = blocks.map((b) => `[${formatTimestamp(b.startSec)}] ${b.text}`);
  const full = lines.join('\n');
  if (full.length <= maxChars) return full;

  const perLineBudget = Math.max(90, Math.floor(maxChars / lines.length) - 10);
  const compressed: string[] = [];
  let total = 0;

  for (const b of blocks) {
    const prefix = `[${formatTimestamp(b.startSec)}] `;
    const snippet =
      b.text.length > perLineBudget
        ? `${b.text.slice(0, perLineBudget - 1).trimEnd()}…`
        : b.text;
    const line = prefix + snippet;
    if (total + line.length + 1 > maxChars) break;
    compressed.push(line);
    total += line.length + 1;
  }

  return compressed.join('\n');
}

export const SUMMARY_JSON_SCHEMA = {
  name: 'video_summary_ru',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      tldr: { type: 'string' },
      takeaways: {
        type: 'array',
        items: { type: 'string' },
      },
      chapters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            timestamp: { type: 'string' },
            title: { type: 'string' },
            bullet: { type: 'string' },
          },
          required: ['timestamp', 'title', 'bullet'],
          additionalProperties: false,
        },
      },
    },
    required: ['tldr', 'takeaways', 'chapters'],
    additionalProperties: false,
  },
} as const;

export function buildSummarySystemPrompt(): string {
  return [
    'You are an expert technical editor creating a crisp, scannable Russian study summary of an English YouTube video.',
    'Rules:',
    '1. Write everything in clear, natural, modern Russian. Keep established IT/AI terms (LLM, API, Claude, prompt) natural.',
    '2. "tldr": 1–2 concise sentences capturing the main idea of the video (no fluff).',
    '3. "takeaways": 3–5 short, high-signal bullet points (each 1 concise sentence).',
    '4. "chapters": 4–9 chronological key moments. For "timestamp", COPY the exact "MM:SS" (or "H:MM:SS") marker directly from the [MM:SS] tags in the transcript — NEVER invent timestamps beyond the end of the transcript.',
    '5. Output ONLY valid JSON matching: {"tldr":"...","takeaways":["..."],"chapters":[{"timestamp":"00:00","title":"...","bullet":"..."}]}.',
  ].join('\n');
}

export function buildSummaryUserPrompt(
  videoTitle: string,
  channelName: string,
  timestampedTranscript: string,
): string {
  const parts: string[] = [];
  if (videoTitle.trim()) parts.push(`Video title: ${videoTitle.trim()}`);
  if (channelName.trim()) parts.push(`Channel: ${channelName.trim()}`);
  parts.push('Timestamped English transcript:');
  parts.push(timestampedTranscript);
  parts.push('Return the Russian structured JSON summary now:');
  return parts.join('\n');
}

export function parseSummaryJson(
  rawText: string,
  maxDurationSec?: number,
): {
  tldr: string;
  takeaways: string[];
  chapters: SummaryChapter[];
} {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, '')
    .trim();

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } else {
      throw new Error('LLM вернула конспект не в формате JSON');
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Пустой ответ при генерации конспекта');
  }

  const obj = parsed as Record<string, unknown>;
  const tldr = typeof obj.tldr === 'string' ? obj.tldr.trim() : '';

  const rawTakeaways = Array.isArray(obj.takeaways)
    ? obj.takeaways
    : Array.isArray(obj.keyPoints)
      ? obj.keyPoints
      : [];
  const takeaways = rawTakeaways
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim())
    .slice(0, 6);

  const rawChapters = Array.isArray(obj.chapters)
    ? obj.chapters
    : Array.isArray(obj.sections)
      ? obj.sections
      : [];

  const chapters: SummaryChapter[] = [];
  for (const item of rawChapters) {
    if (!item || typeof item !== 'object') continue;
    const ch = item as Record<string, unknown>;
    const title =
      typeof ch.title === 'string'
        ? ch.title.trim()
        : typeof ch.heading === 'string'
          ? ch.heading.trim()
          : '';
    const bullet =
      typeof ch.bullet === 'string'
        ? ch.bullet.trim()
        : typeof ch.summary === 'string'
          ? ch.summary.trim()
          : '';
    if (!title && !bullet) continue;
    const timeSec = parseTimestampToSec(
      ch.timestamp ?? ch.timeSec ?? ch.time ?? 0,
      maxDurationSec,
    );
    chapters.push({
      timeSec,
      title: title || formatTimestamp(timeSec),
      bullet,
    });
  }

  chapters.sort((a, b) => a.timeSec - b.timeSec);

  if (!tldr && chapters.length === 0) {
    throw new Error('В ответе LLM не удалось найти структуру конспекта');
  }

  return { tldr, takeaways, chapters };
}

export function formatSummaryMarkdown(
  summary: VideoSummary,
  videoTitle: string,
  videoUrl: string,
): string {
  const lines: string[] = [];
  lines.push(`# ${videoTitle || 'Конспект видео'}`);
  if (videoUrl) lines.push(`\n${videoUrl}`);
  if (summary.tldr) {
    lines.push('\n## Главное');
    lines.push(summary.tldr);
  }
  if (summary.takeaways && summary.takeaways.length > 0) {
    lines.push('\n## Ключевые тезисы');
    for (const point of summary.takeaways) {
      lines.push(`- ${point}`);
    }
  }
  if (summary.chapters.length > 0) {
    lines.push('\n## Таймкоды');
    for (const ch of summary.chapters) {
      const ts = formatTimestamp(ch.timeSec);
      const link = videoUrl ? `[${ts}](${videoUrl}&t=${ch.timeSec}s)` : ts;
      lines.push(`- **${link} — ${ch.title}**${ch.bullet ? `: ${ch.bullet}` : ''}`);
    }
  }
  return lines.join('\n');
}

export function formatTranscriptMarkdown(
  cues: ReadonlyArray<Pick<MergedCue, 'startMs' | 'text' | 'translatedText'>>,
  videoTitle: string,
  videoUrl: string,
  lang: 'ru' | 'en' | 'both',
): string {
  const lines: string[] = [];
  lines.push(`# Транскрипт: ${videoTitle || 'YouTube'}`);
  if (videoUrl) lines.push(`\n${videoUrl}\n`);
  for (const cue of cues) {
    const sec = Math.floor(cue.startMs / 1000);
    const ts = formatTimestamp(sec);
    const ru = cue.translatedText?.trim() || cue.text;
    const en = cue.text;
    if (lang === 'en') {
      lines.push(`- **${ts}** ${en}`);
    } else if (lang === 'ru') {
      lines.push(`- **${ts}** ${ru}`);
    } else {
      lines.push(`- **${ts}** ${ru}`);
      lines.push(`  *${en}*`);
    }
  }
  return lines.join('\n');
}
