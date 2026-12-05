import { describe, expect, it } from 'vitest';
import {
  decodeHtmlEntities,
  parseTimedTextPayload,
} from '../src/lib/json3-parser';

describe('json3-parser', () => {
  it('decodes named, decimal, and hex HTML entities', () => {
    expect(decodeHtmlEntities('Tom &amp; Jerry&#39;s &#x22;Show&#x22;')).toBe(
      'Tom & Jerry\'s "Show"',
    );
  });

  it('parses json3 events, ignores blank events, and trims rolling ASR overlaps', () => {
    const payload = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: '\n' }] },
        {
          tStartMs: 1000,
          dDurationMs: 4000,
          segs: [{ utf8: 'Hello ' }, { utf8: 'world' }],
        },
        {
          tStartMs: 1150,
          dDurationMs: 3800,
          segs: [{ utf8: 'Hello world' }], // duplicate rolling event <350ms
        },
        {
          tStartMs: 2500,
          dDurationMs: 3000,
          segs: [{ utf8: 'next &amp; line' }],
        },
      ],
    });

    const cues = parseTimedTextPayload(payload);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ startMs: 1000, endMs: 2500, text: 'Hello world' });
    expect(cues[1]).toEqual({ startMs: 2500, endMs: 5500, text: 'next & line' });
  });

  it('parses srv3 XML timedtext fallback', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <timedtext format="3"><body>
        <p t="500" d="1500"><s>First </s><s>segment</s></p>
        <p t="2200" d="1800">Second&#39;s part</p>
      </body></timedtext>`;

    const cues = parseTimedTextPayload(xml);
    expect(cues).toEqual([
      { startMs: 500, endMs: 2000, text: 'First segment' },
      { startMs: 2200, endMs: 4000, text: "Second's part" },
    ]);
  });

  it('parses standard XML <text> timedtext fallback', () => {
    const xml = `<transcript>
      <text start="1.25" dur="2.5">Welcome to Anthropic Academy.</text>
      <text start="4.0" dur="3.0">Let&apos;s build with Claude.</text>
    </transcript>`;

    const cues = parseTimedTextPayload(xml);
    expect(cues).toEqual([
      { startMs: 1250, endMs: 3750, text: 'Welcome to Anthropic Academy.' },
      { startMs: 4000, endMs: 7000, text: "Let's build with Claude." },
    ]);
  });

  it('splits multi-sentence json3 ASR event using word-level tOffsetMs', () => {
    const payload = JSON.stringify({
      events: [
        {
          tStartMs: 5000,
          dDurationMs: 4000,
          segs: [
            { utf8: "I'm", tOffsetMs: 0 },
            { utf8: ' Maggie', tOffsetMs: 300 },
            { utf8: ' Vo.', tOffsetMs: 700 },
            { utf8: ' Welcome', tOffsetMs: 2100 },
            { utf8: ' everyone!', tOffsetMs: 2600 },
          ],
        },
      ],
    });

    const cues = parseTimedTextPayload(payload);
    expect(cues).toEqual([
      { startMs: 5000, endMs: 7100, text: "I'm Maggie Vo." },
      { startMs: 7100, endMs: 9000, text: 'Welcome everyone!' },
    ]);
  });

  it('splits multi-sentence manual caption event proportionally while preserving abbreviations and decimals', () => {
    const payload = JSON.stringify({
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 4000,
          segs: [{ utf8: 'Dr. Smith released v3.14 today. It works fast!' }],
        },
      ],
    });

    const cues = parseTimedTextPayload(payload);
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('Dr. Smith released v3.14 today.');
    expect(cues[1].text).toBe('It works fast!');
    expect(cues[0].startMs).toBe(1000);
    expect(cues[0].endMs).toBe(cues[1].startMs);
    expect(cues[1].endMs).toBe(5000);
  });

  it('returns empty array for empty or invalid input', () => {
    expect(parseTimedTextPayload('')).toEqual([]);
    expect(parseTimedTextPayload('{invalid json')).toEqual([]);
  });
});
