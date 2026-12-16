import { describe, expect, it } from 'vitest';
import { blockBilingualPlacement, stackedPlacement, translationRenderKind } from '../src/lib/bilingual-layout';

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
  it('стэк кнопки/ссылки: в предложении и во flex — сбоку, в обычном потоке — снизу', () => {
    expect(stackedPlacement({ contentTag: 'H2', interactiveDisplay: 'block' })).toBe('side');
    expect(stackedPlacement({ contentTag: 'P', interactiveDisplay: 'inline' })).toBe('side');
    expect(stackedPlacement({ contentTag: null, interactiveDisplay: 'flex' })).toBe('side');
    expect(stackedPlacement({ contentTag: null, interactiveDisplay: 'inline-flex' })).toBe('side');
    expect(stackedPlacement({ contentTag: null, interactiveDisplay: 'block', emphasized: true })).toBe('side');
    expect(stackedPlacement({ contentTag: null, interactiveDisplay: 'block' })).toBe('below');
    expect(stackedPlacement({ contentTag: null, interactiveDisplay: 'inline-block' })).toBe('below');
  });
  it('блок во flex/grid окружении вставляется внутрь, в обычном потоке — соседом', () => {
    expect(blockBilingualPlacement({ parentDisplay: 'flex', selfDisplay: 'block' })).toBe('inner');
    expect(blockBilingualPlacement({ parentDisplay: 'block', selfDisplay: 'grid' })).toBe('inner');
    expect(blockBilingualPlacement({ parentDisplay: 'block', selfDisplay: 'block' })).toBe('sibling');
  });
  it('короткие служебные строки в div/span заменяются, длинная проза остаётся двуязычной', () => {
    expect(translationRenderKind({ ...base, parentTag: 'DIV', textLength: 40 })).toBe('replace');
    expect(translationRenderKind({ ...base, parentTag: 'DIV', textLength: 300 })).toBe('bilingual-inline');
  });
});
