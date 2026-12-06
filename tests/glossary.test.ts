import { describe, expect, it } from 'vitest';
import {
  applyGlossaryToCues,
  applyGlossaryToText,
  extractGlossaryTerms,
} from '../src/lib/glossary';

describe('glossary (ASR proper-noun recovery)', () => {
  it('harvests long brand-like tokens from title and channel', () => {
    const terms = extractGlossaryTerms(
      'ИИ-беглость: основа и курс | Anthropic course',
      'Anthropic',
    );
    expect(terms).toContain('Anthropic');
    // Russian tokens (Cyrillic) are ignored
    expect(terms.every((t) => /^[A-Za-z]/.test(t))).toBe(true);
  });

  it('fixes the Anthropic→entropic ASR mishearing', () => {
    const terms = extractGlossaryTerms('', 'Anthropic');
    expect(applyGlossaryToText('I work on the education team at Entropic.', terms)).toBe(
      'I work on the education team at Anthropic.',
    );
    expect(applyGlossaryToText('He joined entropic last year.', terms)).toBe(
      'He joined Anthropic last year.',
    );
    expect(applyGlossaryToText('Anthropicт is spelled right here.', terms)).toContain(
      'Anthropic',
    );
  });

  it('leaves unrelated and correctly spelled words untouched', () => {
    const terms = extractGlossaryTerms('', 'Anthropic');
    expect(applyGlossaryToText('Entropy is a thermodynamic concept.', terms)).toBe(
      'Entropy is a thermodynamic concept.',
    );
    expect(applyGlossaryToText('Zebras live in the tropics.', terms)).toBe(
      'Zebras live in the tropics.',
    );
    // Tokens too far from the brand (length diff > 2) are left intact
    expect(applyGlossaryToText('He said anthropicals are tricky.', terms)).toBe(
      'He said anthropicals are tricky.',
    );
  });

  it('does not harvest short or lowercase generic tokens', () => {
    expect(extractGlossaryTerms('the and with from', 'ted')).toEqual([]);
    // "fluent" (7 chars incl. trailing) is short; lowercase generic words are excluded
    expect(extractGlossaryTerms('ai fluency guide', '')).toEqual([]);
  });

  it('applies corrections across cue objects, preserving other fields', () => {
    const terms = extractGlossaryTerms('', 'Anthropic');
    const corrected = applyGlossaryToCues(
      [{ text: 'She is from entropic.', startMs: 1000, endMs: 2000 }],
      terms,
    );
    expect(corrected).toEqual([{ text: 'She is from Anthropic.', startMs: 1000, endMs: 2000 }]);
  });

  it('is a no-op when there are no glossary terms', () => {
    const cues = [{ text: 'entropic', startMs: 0, endMs: 1 }];
    expect(applyGlossaryToCues(cues, [])).toEqual(cues);
    expect(applyGlossaryToText('entropic', [])).toBe('entropic');
  });
});
