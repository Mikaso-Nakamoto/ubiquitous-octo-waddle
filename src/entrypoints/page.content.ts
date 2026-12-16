import { planBatches } from '../lib/chunk-planner';
import { loadSettings } from '../lib/storage';
import { shouldTranslateText, splitPreservingWhitespace } from '../lib/text-utils';
import type { ContentRequest, PageStatus, TranslateBatchResponse } from '../types/messages';
import type { ExtensionSettings } from '../types/settings';

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
  'CODE', 'PRE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'TITLE',
]);

interface OriginalNode {
  node: Text;
  original: string;
}

let status: PageStatus = {
  state: 'idle',
  translated: 0,
  total: 0,
  provider: 'google',
  mode: 'replace',
  message: 'Страница не переведена',
  url: location.href,
  title: document.title,
};

let originals: OriginalNode[] = [];
let bilingualNodes: HTMLElement[] = [];
let runToken = 0;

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
      if (parent.closest('script, style, noscript, textarea, code, pre, svg, [contenteditable="true"], [translate="no"], .notranslate, #babel-boson-selection-card, [data-bb-translation]')) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
      if (!shouldTranslateText(textNode.data)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current: Node | null;
  while ((current = walker.nextNode()) !== null) result.push(current as Text);
  return result;
}

function applyTranslation(
  node: Text,
  core: string,
  prefix: string,
  suffix: string,
  translated: string,
  mode: ExtensionSettings['displayMode'],
): void {
  if (mode === 'replace') {
    node.data = prefix + translated + suffix;
    return;
  }
  // bilingual: оригинал не трогаем, перевод — отдельным узлом сразу после текста
  const span = document.createElement('span');
  span.dataset.bbTranslation = 'true';
  span.textContent = translated;
  span.style.cssText =
    'display:block;margin-top:2px;padding:2px 6px;border-left:2px solid #f5b942;background:rgba(245,185,66,.10);color:inherit;opacity:.92;font-size:.92em;line-height:1.35;border-radius:0 4px 4px 0;';
  node.parentNode?.insertBefore(span, node.nextSibling);
  bilingualNodes.push(span);
  void core;
}

function restorePage(): void {
  runToken++; // отменяет все идущие батчи
  for (const { node, original } of originals) {
    if (node.isConnected) node.data = original;
  }
  for (const el of bilingualNodes) el.remove();
  originals = [];
  bilingualNodes = [];
  status = {
    ...status,
    state: 'idle',
    translated: 0,
    total: 0,
    message: 'Показан оригинал',
    url: location.href,
    title: document.title,
  };
}

async function translatePage(): Promise<void> {
  if (status.state === 'translating' || status.state === 'collecting') return;
  const settings = await loadSettings();
  if (!settings.enabled) {
    status = { ...status, state: 'error', message: 'Расширение выключено в настройках', provider: settings.provider, mode: settings.displayMode };
    return;
  }

  // Повторный перевод уже переведённой страницы не должен переводить RU->RU
  if (originals.length > 0) restorePage();
  const myToken = ++runToken;

  status = {
    state: 'collecting',
    translated: 0,
    total: 0,
    provider: settings.provider,
    mode: settings.displayMode,
    message: 'Собираю текст на странице…',
    url: location.href,
    title: document.title,
  };

  const nodes = collectTextNodes();
  if (nodes.length === 0) {
    status = { ...status, state: 'error', message: 'Не нашёл английского текста на этой странице' };
    return;
  }

  const items = nodes.map((node, id) => {
    originals.push({ node, original: node.data });
    const { core } = splitPreservingWhitespace(node.data);
    return { id, text: core };
  });

  status = { ...status, state: 'translating', total: items.length, message: `Перевожу: 0 / ${items.length}` };

  const batches = planBatches(items);
  try {
    for (const batch of batches) {
      if (myToken !== runToken) break;
      const res = (await browser.runtime.sendMessage({
        type: 'TRANSLATE_BATCH',
        items: batch,
        pageTitle: document.title,
        siteHost: location.host,
        settings,
      })) as TranslateBatchResponse;

      if (!res.ok) throw new Error(res.error);
      if (myToken !== runToken) break;

      for (const item of batch) {
        const translated = res.translations[item.id];
        if (!translated) continue;
        const node = nodes[item.id];
        if (!node.isConnected) continue;
        const { prefix, suffix, core } = splitPreservingWhitespace(node.data);
        applyTranslation(node, core, prefix, suffix, translated, settings.displayMode);
        status.translated++;
      }
      status.message = `Перевожу: ${status.translated} / ${status.total}`;
    }
    if (myToken === runToken) {
      status = {
        ...status,
        state: 'done',
        message:
          settings.displayMode === 'replace'
            ? `Готово: заменено ${status.translated} фрагментов. Alt+T — вернуть оригинал`
            : `Готово: добавлено ${status.translated} переводов. Alt+T — убрать`,
      };
    }
  } catch (err) {
    if (myToken !== runToken) return;
    // Частично переведённое не оставляем мусором в bilingual, а в replace честно показываем ошибку
    status = {
      ...status,
      state: 'error',
      message: err instanceof Error ? err.message : 'Ошибка перевода. Проверь провайдер в настройках.',
    };
  }
}

function showSelectionCard(original: string, translation: string): void {
  document.getElementById('babel-boson-selection-card')?.remove();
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

  const card = document.createElement('div');
  card.id = 'babel-boson-selection-card';
  card.style.cssText = [
    'position:absolute',
    `top:${Math.max(8, top)}px`,
    `left:${Math.max(8, left)}px`,
    'z-index:2147483647',
    'max-width:360px',
    'background:#141419',
    'color:#f2f2f2',
    'border:1px solid rgba(255,255,255,.16)',
    'border-radius:10px',
    'padding:10px 12px',
    'box-shadow:0 10px 32px rgba(0,0,0,.45)',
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
    'position:absolute;top:4px;right:8px;background:none;border:none;color:#aaa;font-size:17px;cursor:pointer;padding:2px;';
  close.addEventListener('click', () => card.remove());

  card.append(src, dst, close);
  document.documentElement.appendChild(card);
  setTimeout(() => card.remove(), 20_000);
}

export default defineContentScript({
  matches: ['*://*/*'],
  runAt: 'document_idle',
  main() {
    document.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key.toLowerCase() === 't' || e.key.toLowerCase() === 'е')) {
        e.preventDefault();
        if (status.state === 'done' || originals.length > 0 || bilingualNodes.length > 0) restorePage();
        else void translatePage();
      }
    });

    browser.runtime.onMessage.addListener((message: unknown): Promise<PageStatus> | PageStatus | undefined => {
      const req = message as ContentRequest | undefined;
      if (!req || typeof req.type !== 'string') return undefined;
      switch (req.type) {
        case 'CONTENT_TRANSLATE_PAGE':
          void translatePage();
          return { ...status, url: location.href, title: document.title };
        case 'CONTENT_RESTORE_PAGE':
          restorePage();
          return { ...status };
        case 'CONTENT_TOGGLE_PAGE':
          if (status.state === 'done' || originals.length > 0 || bilingualNodes.length > 0) restorePage();
          else void translatePage();
          return { ...status, url: location.href, title: document.title };
        case 'CONTENT_GET_STATUS':
          return { ...status, url: location.href, title: document.title };
        case 'SHOW_SELECTION_TRANSLATION':
          showSelectionCard(req.original, req.translation);
          return { ...status, url: location.href, title: document.title };
        default:
          return undefined;
      }
    });
  },
});
