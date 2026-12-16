import { describe, expect, it } from 'vitest';
import {
  hashText,
  isProtectedTerm,
  looksLikeEnglishText,
  shouldTranslateText,
  splitPreservingWhitespace,
} from '../src/lib/text-utils';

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
  it('не переводит имена собственные целиком: Dart — не «Дротик»', () => {
    expect(isProtectedTerm('Dart')).toBe(true);
    expect(isProtectedTerm('Haskell')).toBe(true);
    expect(isProtectedTerm('GitHub')).toBe(true);
    expect(shouldTranslateText('Dart')).toBe(false);
    expect(shouldTranslateText('Java')).toBe(false);
    // Но предложение с этим словом — обычный текст
    expect(shouldTranslateText('Learn Dart step by step with examples')).toBe(true);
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

describe('looksLikeEnglishText', () => {
  it('определяет английскую и русскую страницы, на коротких выборках молчит', () => {
    const english = 'Welcome to the course. '.repeat(10) + 'Learn how artificial intelligence works with practical examples and exercises for everyone.';
    const russian = 'Добро пожаловать на курс. '.repeat(10) + 'Изучите, как работает искусственный интеллект, на практических примерах и упражнениях для всех.';
    expect(looksLikeEnglishText(english)).toBe(true);
    expect(looksLikeEnglishText(russian)).toBe(false);
    expect(looksLikeEnglishText('Short title')).toBeNull();
    expect(looksLikeEnglishText('')).toBeNull();
  });
});

describe('hashText', () => {
  it('стабилен и различает строки', () => {
    expect(hashText('hello')).toBe(hashText('hello'));
    expect(hashText('hello')).not.toBe(hashText('world'));
  });
});
