import { describe, expect, it } from 'vitest';
import { bilingualPlacement } from '../src/lib/bilingual-layout';

describe('bilingualPlacement', () => {
  it('длинный абзац — блоком под оригиналом', () => {
    expect(bilingualPlacement({ parentTag: 'P', inInlineContext: false, textLength: 200 })).toBe('block');
    expect(bilingualPlacement({ parentTag: 'H2', inInlineContext: false, textLength: 80 })).toBe('block');
  });
  it('подписи форм, кнопки, ссылки и пункты меню — только инлайн', () => {
    expect(bilingualPlacement({ parentTag: 'LABEL', inInlineContext: true, textLength: 20 })).toBe('inline');
    expect(bilingualPlacement({ parentTag: 'SPAN', inInlineContext: true, textLength: 120 })).toBe('inline');
    expect(bilingualPlacement({ parentTag: 'A', inInlineContext: true, textLength: 30 })).toBe('inline');
  });
  it('короткий пункт списка не превращается в плашку во всю ширину', () => {
    expect(bilingualPlacement({ parentTag: 'LI', inInlineContext: false, textLength: 12 })).toBe('inline');
  });
  it('обычный div — инлайн, страница не разъезжается', () => {
    expect(bilingualPlacement({ parentTag: 'DIV', inInlineContext: false, textLength: 300 })).toBe('inline');
  });
});
