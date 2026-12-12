import { describe, expect, it } from 'vitest';
import { buildPipCueText } from '../src/ui/pip-track';

describe('buildPipCueText', () => {
  it('returns null for empty payload', () => {
    expect(buildPipCueText(null, 'both')).toBeNull();
    expect(buildPipCueText({}, 'ru')).toBeNull();
    expect(buildPipCueText({ en: '   ', ru: '\n' }, 'both')).toBeNull();
  });

  it('collapses whitespace and newlines', () => {
    expect(buildPipCueText({ en: 'a   b\n\nc', ru: 'раз\n два' }, 'both')).toBe('a b c\nраз два');
  });

  it('mode=ru keeps only the Russian line', () => {
    expect(buildPipCueText({ en: 'hello', ru: 'привет' }, 'ru')).toBe('привет');
  });

  it('mode=en keeps only the English line', () => {
    expect(buildPipCueText({ en: 'hello', ru: 'привет' }, 'en')).toBe('hello');
  });

  it('mode=both puts EN line above RU line', () => {
    expect(buildPipCueText({ en: 'hello', ru: 'привет' }, 'both')).toBe('hello\nпривет');
  });

  it('respects strict modes when a line is missing', () => {
    expect(buildPipCueText({ en: 'hello', ru: '' }, 'ru')).toBeNull();
    expect(buildPipCueText({ en: '', ru: 'привет' }, 'en')).toBeNull();
  });

  it('mode=both falls back to the available line', () => {
    expect(buildPipCueText({ en: 'hello', ru: '' }, 'both')).toBe('hello');
    expect(buildPipCueText({ en: '', ru: 'привет' }, 'both')).toBe('привет');
  });
});
