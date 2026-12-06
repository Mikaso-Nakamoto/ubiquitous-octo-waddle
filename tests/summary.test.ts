import { describe, expect, it } from 'vitest';
import {
  buildTimestampedTranscript,
  formatSummaryMarkdown,
  formatTimestamp,
  formatTranscriptMarkdown,
  parseSummaryJson,
  parseTimestampToSec,
} from '../src/lib/summary';

describe('summary utilities', () => {
  it('formats and parses timestamps cleanly', () => {
    expect(formatTimestamp(8)).toBe('00:08');
    expect(formatTimestamp(135)).toBe('02:15');
    expect(formatTimestamp(3665)).toBe('1:01:05');

    expect(parseTimestampToSec(42)).toBe(42);
    expect(parseTimestampToSec('02:15')).toBe(135);
    expect(parseTimestampToSec('1:01:05')).toBe(3665);

    // Guard against small LLMs dropping the colon in MM:SS (e.g. "03:04" -> 304 on a 261s video)
    expect(parseTimestampToSec(304, 261)).toBe(184); // 03:04
    expect(parseTimestampToSec(409, 261)).toBe(249); // 04:09
    expect(parseTimestampToSec(999, 261)).toBe(261); // clamped to video end
  });

  it('builds timestamped transcript and compresses very long videos within char budget', () => {
    const longCues = Array.from({ length: 400 }, (_, i) => ({
      startMs: i * 10_000,
      endMs: (i + 1) * 10_000,
      text: `Important technical explanation sentence number ${i} about neural networks and prompts.`,
    }));

    const out = buildTimestampedTranscript(longCues, 2500);
    expect(out.length).toBeLessThanOrEqual(2500);
    expect(out).toContain('[00:00]');
    const lines = out.split('\n');
    expect(lines.length).toBeGreaterThan(5);
  });

  it('parses summary JSON including Gemma 4 thinking blocks, takeaways, and string timestamps', () => {
    const raw = `<|channel>thought
Planning chapters...
<channel|>
\`\`\`json
{
  "tldr": "Курс о практической работе с ИИ.",
  "takeaways": ["ИИ эффективнее как партнёр.", "Фреймворк 4D помогает проверять ответы."],
  "chapters": [
    { "timeSec": "02:10", "title": "Четыре навыка", "bullet": "Разбор фреймворка 4D." },
    { "timeSec": 8, "title": "Знакомство", "bullet": "Кто авторы курса." }
  ]
}
\`\`\``;

    const parsed = parseSummaryJson(raw);
    expect(parsed.tldr).toBe('Курс о практической работе с ИИ.');
    expect(parsed.takeaways).toEqual([
      'ИИ эффективнее как партнёр.',
      'Фреймворк 4D помогает проверять ответы.',
    ]);
    expect(parsed.chapters).toEqual([
      { timeSec: 8, title: 'Знакомство', bullet: 'Кто авторы курса.' },
      { timeSec: 130, title: 'Четыре навыка', bullet: 'Разбор фреймворка 4D.' },
    ]);
  });

  it('formats Summary and Transcript Markdown exports with timestamps', () => {
    const md = formatSummaryMarkdown(
      {
        videoId: 'JpGtOfSgR-c',
        tldr: 'Краткий итог.',
        takeaways: ['Главный тезис один.'],
        chapters: [{ timeSec: 65, title: 'Введение', bullet: 'Цель курса.' }],
        provider: 'lmstudio',
        model: 'hy-mt2-7b',
        createdAt: Date.now(),
      },
      'AI Fluency Lesson 1',
      'https://www.youtube.com/watch?v=JpGtOfSgR-c',
    );

    expect(md).toContain('# AI Fluency Lesson 1');
    expect(md).toContain('## Ключевые тезисы');
    expect(md).toContain('- Главный тезис один.');
    expect(md).toContain('[01:05](https://www.youtube.com/watch?v=JpGtOfSgR-c&t=65s)');

    const cues = [
      { startMs: 8000, text: 'Hello everyone', translatedText: 'Всем привет' },
      { startMs: 15000, text: 'Untranslated tail' },
    ];
    const trMd = formatTranscriptMarkdown(
      cues,
      'AI Fluency Lesson 1',
      'https://www.youtube.com/watch?v=JpGtOfSgR-c',
      'ru',
    );
    expect(trMd).toContain('**00:08** Всем привет');
    expect(trMd).toContain('**00:15** Untranslated tail');

    const enMd = formatTranscriptMarkdown(cues, 't', '', 'en');
    expect(enMd).toContain('**00:08** Hello everyone');
    expect(enMd).not.toContain('Всем привет');

    const bothMd = formatTranscriptMarkdown(cues, 't', '', 'both');
    expect(bothMd).toContain('**00:08** Всем привет');
    expect(bothMd).toContain('*Hello everyone*');
  });
});
