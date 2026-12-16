import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildTranslatedFragment, serializeBlock } from '../src/lib/block-text';

function makeBlock(html: string): Element {
  const dom = new JSDOM(`<!doctype html><body><p id="x">${html}</p></body>`);
  return dom.window.document.getElementById('x')!;
}

function fragmentText(fragment: DocumentFragment): string {
  return Array.from(fragment.childNodes)
    .map((n) => n.textContent ?? '')
    .join('');
}

describe('serializeBlock', () => {
  it('абзац со ссылками становится одним фрагментом с маркерами', () => {
    const block = makeBlock(
      'For more information, please review our <a href="/privacy">privacy policy</a> and <a href="/terms">terms of service</a>.',
    );
    const out = serializeBlock(block);
    expect(out).not.toBeNull();
    expect(out!.text).toBe(
      'For more information, please review our ⟦0⟧privacy policy⟦/0⟧ and ⟦1⟧terms of service⟦/1⟧.',
    );
    expect(out!.plainText).toBe(
      'For more information, please review our privacy policy and terms of service.',
    );
    expect(out!.segmentCount).toBe(2);
  });
  it('вложенное форматирование внутри ссылки сохраняется', () => {
    const block = makeBlock('Read <a href="/x"><b>this guide</b> carefully</a> today.');
    const out = serializeBlock(block)!;
    expect(out.text).toBe('Read ⟦0⟧⟦1⟧this guide⟦/1⟧ carefully⟦/0⟧ today.');
  });
  it('блок без inline-элементов группировать нечего', () => {
    expect(serializeBlock(makeBlock('Just plain text without any markup.'))).toBeNull();
  });
  it('блок с блочным потомком отклоняется (его обработают внутри)', () => {
    const dom = new JSDOM('<!doctype html><body><blockquote><p>Inner text here</p></blockquote></body>');
    expect(serializeBlock(dom.window.document.querySelector('blockquote')!)).toBeNull();
  });
  it('считает парные сегменты отдельно от атомных', () => {
    const withLink = serializeBlock(makeBlock('Read <a href="/x">the guide</a> and run <code>make</code> now.'))!;
    expect(withLink.pairedCount).toBe(1);
    expect(withLink.segmentCount).toBe(2);
    const iconOnly = serializeBlock(makeBlock('Status text with an icon <i class="icon-check"></i> shown here.'))!;
    expect(iconOnly.pairedCount).toBe(0);
  });
  it('код — атомный сегмент, его содержимое не переводится', () => {
    const block = makeBlock('Run <code>npm install</code> to get started with the tool.');
    const out = serializeBlock(block)!;
    expect(out.text).toBe('Run ⟦0/⟧ to get started with the tool.');
  });
});

describe('buildTranslatedFragment', () => {
  it('собирает перевод обратно с теми же ссылками и href', () => {
    const original = makeBlock(
      'For more information, please review our <a href="/privacy">privacy policy</a> and <a href="/terms">terms</a>.',
    );
    const clone = original.cloneNode(true) as Element;
    const fragment = buildTranslatedFragment(
      clone,
      'Подробности смотрите в нашей ⟦0⟧политике конфиденциальности⟦/0⟧ и ⟦1⟧условиях⟦/1⟧.',
    );
    expect(fragment).not.toBeNull();
    expect(fragmentText(fragment!)).toBe('Подробности смотрите в нашей политике конфиденциальности и условиях.');
    const links = Array.from(fragment!.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/privacy', '/terms']);
  });
  it('терпит пробелы, которые Google вставляет в маркеры', () => {
    const original = makeBlock('See <a href="/x">the guide</a> for details on this.');
    const clone = original.cloneNode(true) as Element;
    const fragment = buildTranslatedFragment(clone, 'Смотрите ⟦ 0 ⟧руководство⟦ /0 ⟧ по теме.');
    expect(fragment).not.toBeNull();
    expect(fragmentText(fragment!)).toBe('Смотрите руководство по теме.');
  });
  it('потерянные маркеры — null, вызывающий уйдёт в фолбэк', () => {
    const original = makeBlock('See <a href="/x">the guide</a> and <a href="/y">the docs</a> now.');
    const clone = original.cloneNode(true) as Element;
    expect(buildTranslatedFragment(clone, 'Смотрите руководство и документы сейчас.')).toBeNull();
    const clone2 = original.cloneNode(true) as Element;
    expect(buildTranslatedFragment(clone2, 'Смотрите ⟦0⟧руководство⟦/0⟧ сейчас.')).toBeNull();
  });
});
