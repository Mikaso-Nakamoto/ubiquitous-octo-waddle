import {
  buildAdaptivePalette,
  extractFirstCssColor,
  parseCssColor,
  type AdaptivePalette,
  type RgbColor,
} from '../lib/adaptive-color';
import { blockBilingualPlacement, stackedPlacement, translationRenderKind } from '../lib/bilingual-layout';
import { buildTranslatedFragment, serializeBlock } from '../lib/block-text';
import { batchLimitsForProvider, planBatches } from '../lib/chunk-planner';
import { loadSettings, subscribeSettings } from '../lib/storage';
import { looksLikeEnglishText, shouldTranslateText, splitPreservingWhitespace } from '../lib/text-utils';
import type { ContentRequest, PageStatus, TranslateBatchResponse } from '../types/messages';
import type { DisplayMode } from '../types/settings';

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
  'CODE', 'PRE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'TITLE',
]);

const INTERACTIVE_CONTEXT_SELECTOR =
  'a, button, label, summary, [role="button"], [role="menuitem"], [role="tab"], [role="option"]';

/** Кнопки и ссылки в bilingual получают перевод стэком снизу, а не замену и не плашку */
const STACKED_CONTEXT_SELECTOR =
  'a, button, [role="button"], [role="menuitem"], [role="tab"], [role="option"]';

const CONTENT_CONTEXT_SELECTOR =
  'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption, dd, dt';

interface BaseEntry {
  /** Полный исходный текст — чтобы откат и смена режима были 1-в-1 */
  original: string;
  prefix: string;
  core: string;
  suffix: string;
  translation: string | null;
  span: HTMLElement | null;
}

interface TextEntry extends BaseEntry {
  kind: 'text';
  node: Text;
  /** Узел из провалившегося блока: в любом режиме заменяем текст на месте,
   *  иначе фолбэк рвёт абзац плашками между предложениями */
  forceReplace?: boolean;
}

/** placeholder у полей ввода и value у кнопок-инпутов: «watermark» страницы */
interface AttributeEntry extends BaseEntry {
  kind: 'attr';
  element: Element;
  attr: 'placeholder' | 'value';
}

/** Целый блок (абзац/заголовок/пункт) с inline-разметкой: переводится одним фрагментом */
interface BlockEntry extends BaseEntry {
  kind: 'block';
  element: Element;
  originalHTML: string;
  originalStyle: string | null;
  /** Временная обёртка вокруг «сиротской» inline-цепочки в контейнере; при откате разворачивается */
  runWrapper?: boolean;
  /** Маркеры перевода не сохранились — блок переведён по узлам, повторно не трогаем */
  groupDisabled?: boolean;
}

type TranslatedEntry = TextEntry | AttributeEntry | BlockEntry;

let status: PageStatus = {
  state: 'idle',
  translated: 0,
  total: 0,
  provider: 'google',
  mode: 'replace',
  message: 'Страница не переведена',
  url: '',
  title: '',
};

/** Статус для popup: url/title заполняются в момент ответа, а не при импорте модуля */
function currentStatus(): PageStatus {
  return { ...status, url: location.href, title: document.title };
}

let entries: TranslatedEntry[] = [];
let activeMode: DisplayMode = 'replace';
let runToken = 0;

/* ---------- Динамика: меню, попапы, подгружаемый текст ---------- */

/** Уже обработанные узлы/блоки — чтобы наблюдатель не переводил их повторно */
let knownTextNodes = new WeakSet<Text>();
let knownBlockElements = new WeakSet<Element>();
let observer: MutationObserver | null = null;
let dynamicTimer: number | undefined;
let dynamicScanInFlight = false;
let autoTranslateOn = false;
/** Пользователь вернул оригинал вручную — автоперевод на этой странице молчит */
let autoSuppressed = false;

function registerEntries(list: TranslatedEntry[]): void {
  for (const entry of list) {
    if (entry.kind === 'block') knownBlockElements.add(entry.element);
    else if (entry.kind === 'text') knownTextNodes.add(entry.node);
  }
}

function insideKnownBlock(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (knownBlockElements.has(current)) return true;
    current = current.parentElement;
  }
  return false;
}

function pageLooksEnglish(): boolean {
  const sample = document.body?.innerText?.slice(0, 4000) ?? '';
  const verdict = looksLikeEnglishText(sample);
  if (verdict !== null) return verdict;
  return (document.documentElement.lang || '').toLowerCase().startsWith('en');
}

/* ---------- Адаптивные цвета под конкретное место страницы ---------- */

const paletteCache = new Map<Element, AdaptivePalette>();

function effectiveBackground(el: Element): RgbColor | null {
  let current: Element | null = el;
  while (current) {
    const style = window.getComputedStyle(current);
    const parsed = parseCssColor(style.backgroundColor);
    if (parsed && parsed.a >= 0.95) return parsed;
    if (parsed && parsed.a > 0) {
      // Полупрозрачный фон поверх неизвестного — берём его как есть, дальше не гадаем
      return parsed;
    }
    // Реальный фон часто нарисован градиентом при прозрачном backgroundColor
    if (style.backgroundImage && style.backgroundImage !== 'none') {
      const fromGradient = extractFirstCssColor(style.backgroundImage);
      if (fromGradient) return fromGradient;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Контейнер с фиксированной высотой и обрезкой: второй строке перевода там
 * физически негде жить — она налезет на соседей. В таких местах в bilingual
 * честнее просто заменить текст.
 */
function hasConstrainedAncestor(el: Element, maxLevels = 4): boolean {
  let current: Element | null = el;
  for (let level = 0; current && level < maxLevels; level++) {
    if (current.tagName === 'BODY' || current.tagName === 'HTML') break;
    const style = window.getComputedStyle(current);
    const clipped = style.overflowY === 'hidden' || style.overflowY === 'clip' ||
      style.overflow === 'hidden' || style.overflow === 'clip';
    const lineClamped = (style as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp;
    if (lineClamped && lineClamped !== 'none' && lineClamped !== '') return true;
    if (
      clipped &&
      current.clientHeight > 0 &&
      current.scrollHeight > current.clientHeight + 2
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function paletteFor(el: Element): AdaptivePalette {
  const cached = paletteCache.get(el);
  if (cached) return cached;
  const fg = parseCssColor(window.getComputedStyle(el).color);
  const palette = buildAdaptivePalette(effectiveBackground(el), fg);
  paletteCache.set(el, palette);
  return palette;
}

/* ---------- Сбор текста ---------- */

function collectTextNodes(): Text[] {
  if (!document.body) return [];
  const result: Text[] = [];
  const visibilityCache = new Map<Element, boolean>();

  const isVisible = (el: Element): boolean => {
    const cached = visibilityCache.get(el);
    if (cached !== undefined) return cached;
    const style = window.getComputedStyle(el as HTMLElement);
    const visible = style.display !== 'none' && style.visibility !== 'hidden';
    visibilityCache.set(el, visible);
    return visible;
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      const textNode = node as Text;
      const parent = textNode.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, noscript, textarea, code, pre, svg, [contenteditable="true"], [translate="no"], .notranslate, #babel-boson-selection-card, [data-bb-translation], [data-bb-group-root]')) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
      if (knownTextNodes.has(textNode)) return NodeFilter.FILTER_REJECT;
      if (!shouldTranslateText(textNode.data)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current: Node | null;
  while ((current = walker.nextNode()) !== null) result.push(current as Text);
  return result;
}

/**
 * Атрибуты, которые пользователь видит как текст в полях ввода:
 * placeholder («watermark») у input/textarea и value у кнопок-инпутов.
 * В bilingual-режиме у них всё равно виден только один вариант — просто заменяем.
 */
function collectAttributeEntries(): AttributeEntry[] {
  if (!document.body) return [];
  const result: AttributeEntry[] = [];
  const push = (element: Element, attr: AttributeEntry['attr']) => {
    const raw = element.getAttribute(attr);
    if (!raw || !shouldTranslateText(raw)) return;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const { prefix, core, suffix } = splitPreservingWhitespace(raw);
    result.push({
      kind: 'attr',
      element,
      attr,
      original: raw,
      prefix,
      core,
      suffix,
      translation: null,
      span: null,
    });
  };

  for (const el of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
    if (el.closest('[translate="no"], .notranslate')) continue;
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
    push(el, 'placeholder');
  }
  for (const el of document.querySelectorAll('input[type="submit"][value], input[type="button"][value], input[type="reset"][value]')) {
    if (el.closest('[translate="no"], .notranslate')) continue;
    push(el, 'value');
  }
  return result;
}

const BLOCK_CANDIDATE_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption, dd, dt, div';

/**
 * Блоки, которые надо переводить целиком: в них есть inline-разметка (ссылки,
 * выделения), разрезающая одно предложение на несколько текстовых узлов.
 */
function collectBlockEntries(): BlockEntry[] {
  if (!document.body) return [];
  const result: BlockEntry[] = [];
  for (const el of document.querySelectorAll(BLOCK_CANDIDATE_SELECTOR)) {
    if (el.closest('script, style, noscript, svg, [contenteditable="true"], [translate="no"], .notranslate, #babel-boson-selection-card, [data-bb-translation]')) continue;
    // Навигацию и шапку блоками не группируем — там ссылки переведём по отдельности
    if (el.closest('header, nav')) continue;
    if (el.closest(STACKED_CONTEXT_SELECTOR)) continue;
    if (insideKnownBlock(el)) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    if (el.getClientRects().length === 0) continue;

    // Контролы внутри — нельзя. А img/svg сериализатор честно сохранит атомными
    // сегментами, из-за одной иконки в ссылке весь абзац терять нельзя.
    if (el.querySelector('button, input, select, textarea, video, canvas')) continue;
    const serialized = serializeBlock(el);
    if (!serialized) continue;
    // Одна иконка или <br> — не повод группировать: тексту хватит поузлового перевода
    if (serialized.pairedCount === 0) continue;
    if (serialized.text.length > 1800) continue; // слишком большой блок — честнее по узлам
    if (!shouldTranslateText(serialized.plainText)) continue;

    result.push({
      kind: 'block',
      element: el,
      originalHTML: el.innerHTML,
      originalStyle: el.getAttribute('style'),
      original: el.innerHTML,
      prefix: '',
      core: serialized.text,
      suffix: '',
      translation: null,
      span: null,
    });
  }
  result.push(...collectInlineRunEntries(new Set(result.map((e) => e.element))));
  return result;
}

const RUN_CONTAINER_SELECTOR = 'div, section, article, main, li, td, th, blockquote, figure, figcaption, dd, dt, p';
const RUN_BLOCK_TAGS = new Set([
  'P', 'DIV', 'UL', 'OL', 'LI', 'DL', 'TABLE', 'THEAD', 'TBODY', 'TR', 'SECTION',
  'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'FORM', 'FIELDSET', 'FIGURE',
  'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'HR',
]);
const RUN_STOP_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IMG', 'SVG', 'VIDEO', 'CANVAS', 'IFRAME']);

/**
 * «Сиротские» inline-цепочки: текст со ссылками, лежащий прямо в контейнере
 * без собственного абзаца (типичный финал абзаца у CMS: `</p>` закрылся, а
 * продолжение со ссылками осталось в div). Без группировки такие места опять
 * распадаются на рваные поузловые переводы.
 */
function collectInlineRunEntries(realBlockRoots: Set<Element>): BlockEntry[] {
  if (!document.body) return [];
  const result: BlockEntry[] = [];

  for (const container of document.querySelectorAll(RUN_CONTAINER_SELECTOR)) {
    if (realBlockRoots.has(container)) continue;
    if (insideKnownBlock(container)) continue;
    if (container.closest('script, style, noscript, svg, header, nav, [contenteditable="true"], [translate="no"], .notranslate, #babel-boson-selection-card, [data-bb-translation]')) continue;
    if (container.closest(STACKED_CONTEXT_SELECTOR)) continue;
    const containerStyle = window.getComputedStyle(container);
    if (containerStyle.display === 'none' || containerStyle.visibility === 'hidden') continue;
    // Во flex/grid-контейнерах обёртка поменяет состав flex-элементов — там не проза
    if (/flex|grid/.test(containerStyle.display)) continue;
    if (container.getClientRects().length === 0) continue;

    // Режем прямых детей на цепочки: inline идёт в цепочку, блочный элемент её рвёт
    let run: Node[] = [];
    const flush = (): void => {
      const nodes = run;
      run = [];
      if (nodes.length < 3) return;
      // Нужен настоящий «свободный» текст, а не просто ряд ссылок-меню
      const looseText = nodes
        .filter((n) => n.nodeType === 3)
        .map((n) => (n as Text).data.trim())
        .join(' ');
      if (looseText.length < 25) return;

      const probe = document.createElement('span');
      for (const n of nodes) probe.appendChild(n.cloneNode(true));
      const serialized = serializeBlock(probe);
      if (!serialized) return;
      if (serialized.pairedCount === 0) return;
      if (serialized.text.length > 1800) return;
      if (!shouldTranslateText(serialized.plainText)) return;

      // Квалифицировалась — заворачиваем живые узлы во временную обёртку-блок
      const wrapper = document.createElement('span');
      wrapper.dataset.bbGroupWrap = 'true';
      nodes[0].parentNode?.insertBefore(wrapper, nodes[0]);
      for (const n of nodes) wrapper.appendChild(n);
      result.push({
        kind: 'block',
        element: wrapper,
        originalHTML: wrapper.innerHTML,
        originalStyle: null,
        original: wrapper.innerHTML,
        prefix: '',
        core: serialized.text,
        suffix: '',
        translation: null,
        span: null,
        runWrapper: true,
      });
    };

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 3) {
        run.push(child);
        continue;
      }
      if (child.nodeType !== 1) {
        flush();
        continue;
      }
      const el = child as Element;
      if (RUN_STOP_TAGS.has(el.tagName) || RUN_BLOCK_TAGS.has(el.tagName)) {
        flush();
        continue;
      }
      const display = window.getComputedStyle(el).display;
      if (/^(block|flex|grid|table|list-item)/.test(display)) {
        flush();
        continue;
      }
      run.push(child);
    }
    flush();
  }
  return result;
}

/* ---------- Отрисовка: replace / bilingual, живая смена режима ---------- */

function renderEntry(entry: TranslatedEntry): boolean {
  if (entry.translation === null) return false;
  entry.span?.remove();
  entry.span = null;

  // Атрибуты полей (placeholder/value) в любом режиме просто заменяются
  if (entry.kind === 'attr') {
    if (entry.element.isConnected) {
      entry.element.setAttribute(entry.attr, entry.prefix + entry.translation + entry.suffix);
    }
    return true;
  }

  if (entry.kind === 'block') {
    if (entry.groupDisabled) return true;
    if (!entry.element.isConnected) return true;

    if (activeMode === 'bilingual' && !hasConstrainedAncestor(entry.element)) {
      // Оригинал и его inline-стили возвращаем как были (если до этого стояла замена)
      if (entry.originalStyle === null) entry.element.removeAttribute('style');
      else entry.element.setAttribute('style', entry.originalStyle);
      entry.element.innerHTML = entry.originalHTML;
      const built = buildTranslatedFragment(entry.element.cloneNode(true) as Element, entry.translation);
      if (!built) return false;
      const palette = paletteFor(entry.element);
      const chipStyle = `display:block;flex:0 0 100%;grid-column:1 / -1;width:fit-content;max-width:100%;box-sizing:border-box;margin:6px 0 4px;padding:5px 9px;border-radius:5px;background:${palette.background};color:${palette.color};font-size:.95em;line-height:1.55;white-space:normal;`;

      const selfStyle = window.getComputedStyle(entry.element);
      const parentDisplay = entry.element.parentElement
        ? window.getComputedStyle(entry.element.parentElement).display
        : '';
      const placement = blockBilingualPlacement({ parentDisplay, selfDisplay: selfStyle.display });

      if (placement === 'inner') {
        // Во flex/grid окружении соседний блок уедет вправо колонкой —
        // вставляем перевод внутрь того же блока, под его содержимое
        if (/flex/.test(selfStyle.display)) {
          (entry.element as HTMLElement).style.flexWrap = 'wrap';
        }
        const host = document.createElement('span');
        host.setAttribute('data-bb-translation', 'true');
        host.setAttribute('style', chipStyle);
        host.append(...Array.from(built.childNodes));
        entry.element.appendChild(host);
        entry.span = host;
        return true;
      }

      const sibling = entry.element.cloneNode(false) as Element;
      sibling.removeAttribute('id');
      sibling.setAttribute('data-bb-translation', 'true');
      sibling.append(...Array.from(built.childNodes));
      sibling.setAttribute('style', `${sibling.getAttribute('style') ?? ''};${chipStyle}`);
      entry.element.parentNode?.insertBefore(sibling, entry.element.nextSibling);
      entry.span = sibling as HTMLElement;
      return true;
    }

    const template = entry.element.cloneNode(false) as Element;
    template.innerHTML = entry.originalHTML;
    const built = buildTranslatedFragment(template, entry.translation);
    if (!built) return false;
    if (entry.originalStyle === null) entry.element.removeAttribute('style');
    else entry.element.setAttribute('style', entry.originalStyle);
    entry.element.replaceChildren(...Array.from(built.childNodes));
    return true;
  }

  if (!entry.node.isConnected) return true;

  if (activeMode === 'replace' || entry.forceReplace) {
    entry.node.data = entry.prefix + entry.translation + entry.suffix;
    return true;
  }

  // bilingual: у контента — плашка, у кнопок/ссылок — перевод стэком снизу
  // мельче шрифтом, у подписей и коротких служебных строк — просто замена:
  // плашке там негде жить, она наслаивается на соседние элементы.
  const parent = entry.node.parentElement;
  if (!parent) return true;
  const contentAncestor = parent.closest(CONTENT_CONTEXT_SELECTOR);
  const kind = translationRenderKind({
    parentTag: parent.tagName,
    contentTag: contentAncestor?.tagName ?? null,
    inStackedContext: Boolean(parent.closest(STACKED_CONTEXT_SELECTOR)),
    inInteractiveContext: Boolean(parent.closest(INTERACTIVE_CONTEXT_SELECTOR)),
    textLength: entry.core.length,
  });
  if (kind === 'replace' || hasConstrainedAncestor(parent)) {
    entry.node.data = entry.prefix + entry.translation + entry.suffix;
    return true;
  }

  entry.node.data = entry.original;
  const span = document.createElement('span');
  span.dataset.bbTranslation = 'true';
  span.textContent = entry.translation;

  if (kind === 'bilingual-stacked') {
    // Без плашки и фона. Где «вниз» некуда (ссылка в предложении/заголовке,
    // flex-кнопка или навигация) — сбоку в той же кнопке, мельче и с отступом;
    // в остальных местах — второй строкой под оригиналом.
    const stackedAncestor = parent.closest(STACKED_CONTEXT_SELECTOR);
    const parentStyle = window.getComputedStyle(parent);
    const fontWeight = parseInt(parentStyle.fontWeight, 10) || 400;
    const placement = stackedPlacement({
      contentTag: contentAncestor?.tagName ?? null,
      interactiveDisplay: stackedAncestor ? window.getComputedStyle(stackedAncestor).display : '',
      // Заголовки, набранные обычным div: жирно или крупно — значит фраза, а не кнопка-строка
      emphasized: fontWeight >= 600 || parseFloat(parentStyle.fontSize) >= 17,
    });
    span.style.cssText =
      placement === 'side'
        ? [
            'display:inline-block',
            'margin-left:8px',
            'font-size:.8em',
            'line-height:1.35',
            'opacity:.75',
            'white-space:normal',
            'vertical-align:baseline',
          ].join(';')
        : [
            'display:block',
            'flex-basis:100%',
            'width:100%',
            'box-sizing:border-box',
            'font-size:.8em',
            'opacity:.75',
            'white-space:normal',
            'margin-top:3px',
            'line-height:1.35',
          ].join(';');
    entry.node.parentNode?.insertBefore(span, entry.node.nextSibling);
    entry.span = span;
    return true;
  }

  const palette = paletteFor(parent);
  span.style.cssText =
    kind === 'bilingual-block'
      ? [
          'display:block',
          'width:fit-content',
          'max-width:100%',
          'box-sizing:border-box',
          'margin:6px 0 4px',
          'padding:5px 9px',
          'border-radius:5px',
          `background:${palette.background}`,
          `color:${palette.color}`,
          'font-size:.93em',
          'line-height:1.55',
        ].join(';')
      : [
          'display:inline',
          'margin-left:8px',
          'padding:2px 6px',
          'border-radius:4px',
          `background:${palette.background}`,
          `color:${palette.color}`,
          'font-size:.93em',
          'line-height:1.5',
          '-webkit-box-decoration-break:clone',
          'box-decoration-break:clone',
        ].join(';');
  entry.node.parentNode?.insertBefore(span, entry.node.nextSibling);
  entry.span = span;
  return true;
}

/** Перерисовать всё уже переведённое в текущем режиме — без единого сетевого запроса */
function renderAllEntries(): void {
  for (const entry of entries) renderEntry(entry);
}

function doneMessage(): string {
  return activeMode === 'replace'
    ? `Готово: заменено ${status.translated} фрагментов. Alt+T — вернуть оригинал`
    : `Готово: добавлено ${status.translated} переводов. Alt+T — убрать`;
}

function restorePage(): void {
  runToken++; // отменяет все идущие батчи
  stopObserver();
  autoSuppressed = true; // ручной откат важнее автоперевода
  knownTextNodes = new WeakSet();
  knownBlockElements = new WeakSet();
  for (const entry of entries) {
    entry.span?.remove();
    entry.span = null;
    if (entry.kind === 'attr') {
      if (entry.element.isConnected) entry.element.setAttribute(entry.attr, entry.original);
    } else if (entry.kind === 'block') {
      if (entry.element.isConnected) {
        if (entry.runWrapper) {
          // Временная обёртка вокруг inline-цепочки: вернуть узлы как были, без неё
          const temp = document.createElement('span');
          temp.innerHTML = entry.originalHTML;
          entry.element.replaceWith(...Array.from(temp.childNodes));
        } else {
          entry.element.innerHTML = entry.originalHTML;
          if (entry.originalStyle === null) entry.element.removeAttribute('style');
          else entry.element.setAttribute('style', entry.originalStyle);
        }
      }
    } else if (entry.node.isConnected) {
      entry.node.data = entry.original;
    }
  }
  entries = [];
  paletteCache.clear();
  status = {
    ...status,
    state: 'idle',
    translated: 0,
    total: 0,
    message: 'Показан оригинал',
    url: '',
    title: '',
  };
}

/* ---------- Наблюдатель за динамическим контентом ---------- */

/** Наши собственные вставки (плашки, обёртки) наблюдатель должен игнорировать */
function isOwnMutationNode(node: Node): boolean {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el) return false;
  return Boolean(el.closest('[data-bb-translation], [data-bb-group-wrap]'));
}

function startObserver(): void {
  if (observer || !document.body) return;
  observer = new MutationObserver(handleMutations);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    // Меню и попапы чаще всего появляются сменой класса или inline-стиля
    attributeFilter: ['class', 'style', 'hidden'],
  });
}

function stopObserver(): void {
  observer?.disconnect();
  observer = null;
  if (dynamicTimer !== undefined) {
    window.clearTimeout(dynamicTimer);
    dynamicTimer = undefined;
  }
}

function handleMutations(records: MutationRecord[]): void {
  let relevant = false;
  for (const record of records) {
    if (record.type === 'childList') {
      for (const node of Array.from(record.addedNodes)) {
        if (!isOwnMutationNode(node)) {
          relevant = true;
          break;
        }
      }
    } else if (record.type === 'characterData') {
      if (!knownTextNodes.has(record.target as Text) && !isOwnMutationNode(record.target)) {
        relevant = true;
      }
    } else if (record.type === 'attributes') {
      if (!isOwnMutationNode(record.target as Node)) relevant = true;
    }
    if (relevant) break;
  }
  if (!relevant) return;
  // Поток мутаций при открытии меню огромный — даём странице улечься
  window.clearTimeout(dynamicTimer);
  dynamicTimer = window.setTimeout(() => {
    dynamicTimer = undefined;
    void onPageChanged();
  }, 350);
}

async function onPageChanged(): Promise<void> {
  if (entries.length > 0) {
    await scanAndTranslateNewContent();
    return;
  }
  // Страница ещё не переведена: автоперевод ждёт английский контент (в т.ч. SPA)
  if (autoTranslateOn && !autoSuppressed && status.state === 'idle' && pageLooksEnglish()) {
    void translatePage();
  }
}

/** Найти и перевести всё, что появилось на уже переведённой странице */
async function scanAndTranslateNewContent(): Promise<void> {
  if (dynamicScanInFlight || entries.length === 0) return;
  if (status.state !== 'done' && status.state !== 'translating') return;
  const settings = await loadSettings();
  if (!settings.enabled) return;

  dynamicScanInFlight = true;
  const myToken = runToken;
  try {
    const blockEntries = collectBlockEntries();
    for (const b of blockEntries) b.element.setAttribute('data-bb-group-root', '');
    const nodes = collectTextNodes();
    for (const b of blockEntries) b.element.removeAttribute('data-bb-group-root');
    if (blockEntries.length === 0 && nodes.length === 0) return;

    const textEntries: TextEntry[] = nodes.map((node) => {
      const { prefix, core, suffix } = splitPreservingWhitespace(node.data);
      return { kind: 'text', node, original: node.data, prefix, core, suffix, translation: null, span: null };
    });
    const fresh: TranslatedEntry[] = [...blockEntries, ...textEntries];
    // Регистрируем до сети: повторный скан во время перевода не должен дублировать
    registerEntries(fresh);
    entries.push(...fresh);
    status.total += fresh.length;

    const { failedBlocks } = await translateEntryList(fresh, settings, myToken);
    if (failedBlocks.length > 0 && myToken === runToken) {
      await translateFallbackGroups(failedBlocks, settings, myToken);
    }
    if (myToken === runToken && status.state === 'done') {
      status = { ...status, message: doneMessage() };
    }
  } catch {
    // Динамика не критична: оригинал на месте, следующий скан попробует ещё раз
  } finally {
    dynamicScanInFlight = false;
  }
}

/** Живое переключение режима из popup: переведённое — перерисовать, нет — начать переводить */
function setMode(mode: DisplayMode): void {
  activeMode = mode;
  status = { ...status, mode };
  if (entries.length === 0) {
    void translatePage(mode);
    return;
  }
  renderAllEntries();
  if (status.state === 'done') status = { ...status, message: doneMessage() };
}

/** Поузловой фолбэк для блоков, у которых переводчик потерял inline-маркеры */
function collectFallbackTextEntries(group: BlockEntry): TextEntry[] {
  const result: TextEntry[] = [];
  const walker = document.createTreeWalker(group.element, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      const textNode = node as Text;
      const parent = textNode.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, noscript, code, pre, svg, [data-bb-translation]')) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!shouldTranslateText(textNode.data)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let current: Node | null;
  while ((current = walker.nextNode()) !== null) {
    const node = current as Text;
    const { prefix, core, suffix } = splitPreservingWhitespace(node.data);
    result.push({
      kind: 'text',
      node,
      original: node.data,
      prefix,
      core,
      suffix,
      translation: null,
      span: null,
      forceReplace: true,
    });
  }
  return result;
}

async function translateFallbackGroups(
  groups: BlockEntry[],
  settings: Awaited<ReturnType<typeof loadSettings>>,
  myToken: number,
): Promise<void> {
  const fallbackEntries: TextEntry[] = [];
  for (const group of groups) {
    group.groupDisabled = true;
    fallbackEntries.push(...collectFallbackTextEntries(group));
  }
  if (fallbackEntries.length === 0) return;
  registerEntries(fallbackEntries);
  entries.push(...fallbackEntries);
  status.total += Math.max(0, fallbackEntries.length - groups.length);

  const items = fallbackEntries.map((entry, id) => ({ id, text: entry.core }));
  const limits = batchLimitsForProvider(settings.provider);
  for (const batch of planBatches(items, limits.maxItems, limits.maxChars)) {
    if (myToken !== runToken) return;
    const res = (await browser.runtime.sendMessage({
      type: 'TRANSLATE_BATCH',
      items: batch,
      pageTitle: document.title,
      siteHost: location.host,
      settings,
    })) as TranslateBatchResponse;
    if (!res.ok) continue; // оригинал блока уже на месте — просто останется английским
    if (myToken !== runToken) return;
    for (const item of batch) {
      const translated = res.translations[item.id];
      if (!translated) continue;
      const entry = fallbackEntries[item.id];
      entry.translation = translated;
      renderEntry(entry);
      status.translated++;
    }
    status.message = `Перевожу: ${status.translated} / ${status.total}`;
  }
}

interface EntryListResult {
  /** Блоки, у которых переводчик съел inline-маркеры, — им нужен поузловой фолбэк */
  failedBlocks: BlockEntry[];
  /** Сколько уникальных фрагментов не удалось перевести (лимиты сети/API) */
  failedCount: number;
}

/**
 * Перевести список записей. Структура подачи:
 * - одинаковые тексты на странице переводятся ОДИН раз (результат раздаётся всем копиям);
 * - размер батча и параллелизм зависят от провайдера (Google — редко и по одному,
 *   локальная LLM — мелко, облачные LLM — параллельно);
 * - упавший батч не хоронит страницу: его фрагменты просто останутся английскими.
 */
async function translateEntryList(
  list: TranslatedEntry[],
  settings: Awaited<ReturnType<typeof loadSettings>>,
  myToken: number,
): Promise<EntryListResult> {
  const byText = new Map<string, TranslatedEntry[]>();
  for (const entry of list) {
    const group = byText.get(entry.core) ?? [];
    group.push(entry);
    byText.set(entry.core, group);
  }
  const uniqueTexts = Array.from(byText.keys());
  const entriesById = Array.from(byText.values());
  const items = uniqueTexts.map((text, id) => ({ id, text }));

  const limits = batchLimitsForProvider(settings.provider);
  const batches = planBatches(items, limits.maxItems, limits.maxChars);
  const failedBlocks: BlockEntry[] = [];
  let failedCount = 0;
  let cursor = 0;

  const runBatch = async (batch: Array<{ id: number; text: string }>): Promise<void> => {
    let res: TranslateBatchResponse;
    try {
      res = (await browser.runtime.sendMessage({
        type: 'TRANSLATE_BATCH',
        items: batch,
        pageTitle: document.title,
        siteHost: location.host,
        settings,
      })) as TranslateBatchResponse;
    } catch {
      failedCount += batch.length;
      return;
    }
    if (myToken !== runToken) return;
    if (!res.ok) {
      // Лимит провайдера — не ошибка страницы: остальное продолжаем переводить
      failedCount += batch.length;
      return;
    }
    for (const item of batch) {
      const translated = res.translations[item.id];
      const group = entriesById[item.id];
      if (!translated || !group) {
        if (!translated) failedCount++;
        continue;
      }
      for (const entry of group) {
        entry.translation = translated;
        const rendered = renderEntry(entry); // рисует в activeMode — режим переключается на лету
        if (!rendered && entry.kind === 'block') {
          failedBlocks.push(entry);
          continue;
        }
        status.translated++;
      }
    }
    status.message = `Перевожу: ${status.translated} / ${status.total}`;
  };

  const workerCount = Math.max(1, Math.min(limits.concurrency, batches.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < batches.length) {
        if (myToken !== runToken) return;
        const batch = batches[cursor++];
        await runBatch(batch);
      }
    }),
  );
  return { failedBlocks, failedCount };
}

async function translatePage(modeOverride?: DisplayMode): Promise<void> {
  if (status.state === 'translating' || status.state === 'collecting') {
    if (modeOverride) setMode(modeOverride);
    return;
  }
  const settings = await loadSettings();
  const mode = modeOverride ?? settings.displayMode;
  if (!settings.enabled) {
    status = { ...status, state: 'error', message: 'Расширение выключено в настройках', provider: settings.provider, mode };
    return;
  }

  // Повторный перевод уже переведённой страницы не должен переводить RU->RU
  if (entries.length > 0) restorePage();
  const myToken = ++runToken;
  activeMode = mode;

  status = {
    state: 'collecting',
    translated: 0,
    total: 0,
    provider: settings.provider,
    mode,
    message: 'Собираю текст на странице…',
    url: location.href,
    title: document.title,
  };
  paletteCache.clear();

  const blockEntries = collectBlockEntries();
  // Узлы внутри сгруппированных блоков не переводим по отдельности
  for (const b of blockEntries) b.element.setAttribute('data-bb-group-root', '');
  const nodes = collectTextNodes();
  for (const b of blockEntries) b.element.removeAttribute('data-bb-group-root');
  const attributeEntries = collectAttributeEntries();
  if (nodes.length === 0 && attributeEntries.length === 0 && blockEntries.length === 0) {
    status = { ...status, state: 'error', message: 'Не нашёл английского текста на этой странице' };
    return;
  }

  const textEntries: TextEntry[] = nodes.map((node) => {
    const { prefix, core, suffix } = splitPreservingWhitespace(node.data);
    return { kind: 'text', node, original: node.data, prefix, core, suffix, translation: null, span: null };
  });
  entries = [...blockEntries, ...textEntries, ...attributeEntries];
  registerEntries(entries);
  autoSuppressed = false;
  startObserver(); // дальше динамический контент переводится сам
  const items = entries.map((entry, id) => ({ id, text: entry.core }));

  status = { ...status, state: 'translating', total: items.length, message: `Перевожу: 0 / ${items.length}` };

  try {
    const { failedBlocks, failedCount } = await translateEntryList(entries, settings, myToken);
    if (failedBlocks.length > 0 && myToken === runToken) {
      await translateFallbackGroups(failedBlocks, settings, myToken);
    }
    if (myToken === runToken) {
      status = {
        ...status,
        state: 'done',
        message:
          failedCount > 0
            ? `Переведено ${status.translated} из ${status.total}: часть фрагментов не отдала сеть (лимит запросов). Подожди минуту и нажми «Перевести» ещё раз — остаток подхватится из кэша мгновенно.`
            : doneMessage(),
      };
    }
  } catch (err) {
    if (myToken !== runToken) return;
    status = {
      ...status,
      state: 'error',
      message: err instanceof Error ? err.message : 'Ошибка перевода. Проверь провайдер в настройках.',
    };
  }
}

/* ---------- Карточка перевода выделения ---------- */

let dismissSelectionCard: (() => void) | null = null;

function showSelectionCard(original: string, translation: string): void {
  dismissSelectionCard?.();

  const selection = window.getSelection();
  let top = window.scrollY + 80;
  let left = window.scrollX + 24;
  if (selection && selection.rangeCount > 0) {
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      top = window.scrollY + rect.bottom + 8;
      left = Math.min(window.scrollX + rect.left, window.scrollX + window.innerWidth - 380);
    }
  }

  // Карточка — в цветах самой страницы, а не в своём тёмном окне
  const palette = buildAdaptivePalette(
    document.body ? effectiveBackground(document.body) : null,
    document.body ? parseCssColor(window.getComputedStyle(document.body).color) : null,
  );

  const card = document.createElement('div');
  card.id = 'babel-boson-selection-card';
  card.style.cssText = [
    'position:absolute',
    `top:${Math.max(8, top)}px`,
    `left:${Math.max(8, left)}px`,
    'z-index:2147483647',
    'max-width:360px',
    `background:${palette.background}`,
    `color:${palette.color}`,
    `border:1px solid ${palette.border}`,
    'border-radius:10px',
    'padding:10px 28px 10px 12px',
    'box-shadow:0 10px 32px rgba(0,0,0,.35)',
    'font:13px/1.45 system-ui,sans-serif',
  ].join(';');

  const src = document.createElement('div');
  src.textContent = original;
  src.style.cssText = 'opacity:.62;font-size:12px;margin-bottom:5px;white-space:pre-wrap;word-break:break-word;';
  const dst = document.createElement('div');
  dst.textContent = translation;
  dst.style.cssText = 'white-space:pre-wrap;word-break:break-word;';
  const close = document.createElement('button');
  close.textContent = '×';
  close.style.cssText =
    'position:absolute;top:4px;right:8px;background:none;border:none;color:inherit;opacity:.55;font-size:17px;cursor:pointer;padding:2px;';

  card.append(src, dst, close);
  document.documentElement.appendChild(card);

  // Закрытие: крестик, клик в любое место вне карточки, Esc. Слушатели снимаются вместе с карточкой
  const timer = window.setTimeout(() => dismiss(), 20_000);
  function dismiss(): void {
    window.clearTimeout(timer);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    card.remove();
    if (dismissSelectionCard === dismiss) dismissSelectionCard = null;
  }
  function onPointerDown(e: PointerEvent): void {
    if (!card.contains(e.target as Node)) dismiss();
  }
  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') dismiss();
  }
  close.addEventListener('click', dismiss);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  dismissSelectionCard = dismiss;
}

export default defineContentScript({
  matches: ['*://*/*'],
  runAt: 'document_idle',
  main() {
    // Программный инжект из popup не должен вешать второй комплект слушателей
    const guard = window as unknown as { __babelBosonContentLoaded?: boolean };
    if (guard.__babelBosonContentLoaded) return;
    guard.__babelBosonContentLoaded = true;

    // Автоперевод английских страниц при открытии (+ следим за SPA-контентом)
    void (async () => {
      const settings = await loadSettings();
      autoTranslateOn = settings.autoTranslate;
      if (!settings.enabled || !settings.autoTranslate) return;
      startObserver();
      window.setTimeout(() => {
        if (autoTranslateOn && !autoSuppressed && entries.length === 0 && pageLooksEnglish()) {
          void translatePage();
        }
      }, 900);
    })();
    subscribeSettings((next) => {
      autoTranslateOn = next.autoTranslate;
      if (next.enabled && next.autoTranslate && entries.length === 0 && !autoSuppressed) {
        startObserver();
        if (pageLooksEnglish()) void translatePage();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key.toLowerCase() === 't' || e.key.toLowerCase() === 'е')) {
        e.preventDefault();
        if (status.state === 'done' || entries.length > 0) restorePage();
        else void translatePage();
      }
    });

    // Firefox для runtime.onMessage принимает только Promise в качестве ответа —
    // обычный объект игнорируется, и popup думает, что вкладка не отвечает
    browser.runtime.onMessage.addListener((message: unknown): Promise<PageStatus> | undefined => {
      const req = message as ContentRequest | undefined;
      if (!req || typeof req.type !== 'string') return undefined;
      switch (req.type) {
        case 'CONTENT_TRANSLATE_PAGE':
          void translatePage();
          return Promise.resolve(currentStatus());
        case 'CONTENT_SET_MODE':
          setMode(req.mode);
          return Promise.resolve(currentStatus());
        case 'CONTENT_RESTORE_PAGE':
          restorePage();
          return Promise.resolve(currentStatus());
        case 'CONTENT_TOGGLE_PAGE':
          if (status.state === 'done' || entries.length > 0) restorePage();
          else void translatePage();
          return Promise.resolve(currentStatus());
        case 'CONTENT_GET_STATUS':
          return Promise.resolve(currentStatus());
        case 'SHOW_SELECTION_TRANSLATION':
          showSelectionCard(req.original, req.translation);
          return Promise.resolve(currentStatus());
        default:
          return undefined;
      }
    });
  },
});
