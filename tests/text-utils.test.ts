import { describe, expect, it } from 'vitest';
import { hashText, shouldTranslateText, splitPreservingWhitespace } from '../src/lib/text-utils';

describe('shouldTranslateText', () => {
  it('принимает обычный английский текст', () => {
    expect(shouldTranslateText('Read the documentation carefully')).toBe(true);
    expect(shouldTranslateText('Get started')).toBe(true);
  });
  it('отсекает русский, цифры, URL и короткие обрубки', () => {
    expect(shouldTranslateText('Читать документацию внимательно')).toBe(false);
    expect(shouldTranslateText('123 456')).toBe(false);
    expect(shouldTranslateText('https://example.com/docs')).toBe(false);
    expect(shouldTranslateText('OK')).toBe(false);
    expect(shouldTranslateText('  ')).toBe(false);
  });
  it('не трогает смешанный текст, где русского больше', () => {
    expect(shouldTranslateText('Привет, hello world, это уже переведено')).toBe(false);
  });
});

describe('splitPreservingWhitespace', () => {
  it('сохраняет пробелы по краям', () => {
    expect(splitPreservingWhitespace('  Hello world \n')).toEqual({
      prefix: '  ',
      core: 'Hello world',
      suffix: ' \n',
    });
  });
});

describe('hashText', () => {
  it('стабилен и различает строки', () => {
    expect(hashText('hello')).toBe(hashText('hello'));
    expect(hashText('hello')).not.toBe(hashText('world'));
  });
});
