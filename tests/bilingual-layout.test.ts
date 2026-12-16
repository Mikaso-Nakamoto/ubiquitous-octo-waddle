import { describe, expect, it } from 'vitest';
import { translationRenderKind } from '../src/lib/bilingual-layout';

const base = {
  parentTag: 'SPAN',
  contentTag: null as string | null,
  inStackedContext: false,
  inInteractiveContext: false,
  textLength: 20,
};

describe('translationRenderKind', () => {
  it('контент: короткое — инлайн, длинное — блоком', () => {
    expect(translationRenderKind({ ...base, contentTag: 'LI' })).toBe('bilingual-inline');
    expect(translationRenderKind({ ...base, parentTag: 'P', contentTag: 'P', textLength: 200 })).toBe('bilingual-block');
  });
  it('кнопки и ссылки — перевод стэком снизу, а не замена', () => {
    expect(translationRenderKind({ ...base, parentTag: 'BUTTON', inStackedContext: true, inInteractiveContext: true })).toBe('bilingual-stacked');
    expect(translationRenderKind({ ...base, parentTag: 'A', contentTag: 'LI', inStackedContext: true, inInteractiveContext: true, textLength: 30 })).toBe('bilingual-stacked');
  });
  it('подписи полей заменяются — форме не нужен второй ряд в label', () => {
    expect(translationRenderKind({ ...base, parentTag: 'LABEL', inInteractiveContext: true, textLength: 25 })).toBe('replace');
  });
  it('короткие служебные строки в div/span заменяются, длинная проза остаётся двуязычной', () => {
    expect(translationRenderKind({ ...base, parentTag: 'DIV', textLength: 40 })).toBe('replace');
    expect(translationRenderKind({ ...base, parentTag: 'DIV', textLength: 300 })).toBe('bilingual-inline');
  });
});
