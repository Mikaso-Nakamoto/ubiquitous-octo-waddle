import { describe, expect, it } from 'vitest';
import { translationRenderKind } from '../src/lib/bilingual-layout';

describe('translationRenderKind', () => {
  it('контент: короткое — инлайн, длинное — блоком', () => {
    expect(translationRenderKind({ parentTag: 'SPAN', contentTag: 'LI', inInteractiveContext: false, textLength: 20 })).toBe('bilingual-inline');
    expect(translationRenderKind({ parentTag: 'P', contentTag: 'P', inInteractiveContext: false, textLength: 200 })).toBe('bilingual-block');
    expect(translationRenderKind({ parentTag: 'H2', contentTag: 'H2', inInteractiveContext: false, textLength: 90 })).toBe('bilingual-block');
  });
  it('кнопки, ссылки, подписи и меню в bilingual заменяются — плашке там негде жить', () => {
    expect(translationRenderKind({ parentTag: 'BUTTON', contentTag: null, inInteractiveContext: true, textLength: 10 })).toBe('replace');
    expect(translationRenderKind({ parentTag: 'A', contentTag: 'LI', inInteractiveContext: true, textLength: 30 })).toBe('replace');
    expect(translationRenderKind({ parentTag: 'LABEL', contentTag: null, inInteractiveContext: true, textLength: 25 })).toBe('replace');
  });
  it('короткие служебные строки в div/span заменяются, длинная проза остаётся двуязычной', () => {
    expect(translationRenderKind({ parentTag: 'DIV', contentTag: null, inInteractiveContext: false, textLength: 40 })).toBe('replace');
    expect(translationRenderKind({ parentTag: 'SPAN', contentTag: null, inInteractiveContext: false, textLength: 30 })).toBe('replace');
    expect(translationRenderKind({ parentTag: 'DIV', contentTag: null, inInteractiveContext: false, textLength: 300 })).toBe('bilingual-inline');
  });
});
