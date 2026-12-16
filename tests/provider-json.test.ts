import { describe, expect, it } from 'vitest';
import { cleanSingleLineTranslation, parseLlmTranslationJson } from '../src/lib/providers/types';

describe('parseLlmTranslationJson', () => {
  it('парсит {"translations":[{"id","ru"}]}', () => {
    const out = parseLlmTranslationJson('{"translations":[{"id":1,"ru":"Привет"},{"id":2,"ru":"Мир"}]}', [1, 2]);
    expect(out).toEqual({ 1: 'Привет', 2: 'Мир' });
  });
  it('вытаскивает JSON из markdown-fence и мусора вокруг', () => {
    const out = parseLlmTranslationJson('Вот перевод:\n```json\n{"translations":[{"id":5,"ru":"Да"}]}\n```', [5]);
    expect(out).toEqual({ 5: 'Да' });
  });
  it('не делает позиционный фолбэк при несовпадении длины', () => {
    expect(() => parseLlmTranslationJson('{"translations":[{"ru":"Без id"}]}', [1, 2])).toThrow();
  });
});

describe('cleanSingleLineTranslation', () => {
  it('отсекает мета-отказы модели', () => {
    expect(cleanSingleLineTranslation('Hello there', 'Я не могу перевести этот текст')).toBe('Hello there');
    expect(cleanSingleLineTranslation('Hello there', 'Привет')).toBe('Привет');
  });
});
