/**
 * Блочная сериализация: абзац с inline-разметкой (ссылки, <b>, <i>) переводится
 * как ОДИН текст, а не по текстовым узлам. Inline-элементы превращаются в маркеры:
 *   парный:  ⟦0⟧текст ссылки⟦/0⟧  — элемент-обёртка, содержимое переводится
 *   атомный: ⟦0/⟧                  — элемент как есть (код, иконка, <br>), не переводится
 * После перевода блок собирается обратно с теми же элементами и атрибутами.
 */

const BLOCK_DESCENDANT_TAGS = new Set([
  'P', 'DIV', 'UL', 'OL', 'LI', 'DL', 'TABLE', 'THEAD', 'TBODY', 'TR', 'SECTION',
  'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'FORM', 'FIELDSET', 'FIGURE',
  'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE',
]);

const ATOMIC_TAGS = new Set([
  'CODE', 'KBD', 'SAMP', 'VAR', 'SVG', 'IMG', 'PICTURE', 'BR', 'HR', 'INPUT',
  'BUTTON', 'SELECT', 'TEXTAREA', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME',
  'VIDEO', 'AUDIO', 'CANVAS', 'OBJECT', 'EMBED',
]);

const TOKEN_RE = /⟦\s*(\d+)\s*\/\s*⟧|⟦\s*\/\s*(\d+)\s*⟧|⟦\s*(\d+)\s*⟧/g;

function isAtomicElement(el: Element): boolean {
  if (ATOMIC_TAGS.has(el.tagName)) return true;
  return !(el.textContent ?? '').trim();
}

export interface SerializedBlock {
  /** Текст с маркерами — уходит в перевод как единый фрагмент */
  text: string;
  /** Текст без маркеров — для проверок «а стоит ли переводить» */
  plainText: string;
  /** Сколько inline-элементов внутри (0 — группировать нечего) */
  segmentCount: number;
  /** Сколько из них парных (ссылки, выделения): только они оправдывают группировку */
  pairedCount: number;
}

export function stripBlockMarkers(text: string): string {
  return text.replace(/⟦[^⟧]*⟧/g, '');
}

export function serializeBlock(root: Element): SerializedBlock | null {
  const segmentElements: Element[] = [];
  const parts: string[] = [];
  let pairedCount = 0;
  let invalid = false;

  const walkChildren = (node: Element): void => {
    for (const child of Array.from(node.childNodes)) {
      if (invalid) return;
      if (child.nodeType === 3) {
        parts.push((child as Text).data);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (BLOCK_DESCENDANT_TAGS.has(el.tagName)) {
        invalid = true;
        return;
      }
      const id = segmentElements.length;
      segmentElements.push(el);
      if (isAtomicElement(el)) {
        parts.push(`⟦${id}/⟧`);
        continue;
      }
      pairedCount++;
      parts.push(`⟦${id}⟧`);
      walkChildren(el);
      parts.push(`⟦/${id}⟧`);
    }
  };

  walkChildren(root);
  if (invalid) return null;

  const text = parts.join('').replace(/\s+/g, ' ').trim();
  if (segmentElements.length === 0) return null;
  return {
    text,
    plainText: stripBlockMarkers(text).trim(),
    segmentCount: segmentElements.length,
    pairedCount,
  };
}

/** Элементы-сегменты клона блока в том же порядке, в каком serializeBlock раздаёт id */
export function collectSegmentElements(root: Element): Element[] {
  const result: Element[] = [];
  const walk = (node: Element): void => {
    for (const child of Array.from(node.children)) {
      result.push(child);
      if (!isAtomicElement(child)) walk(child);
    }
  };
  walk(root);
  return result;
}

/**
 * Собирает перевод обратно в DOM-фрагмент, переиспользуя (клонированные) элементы
 * из `rootClone`. Возвращает null, если маркеры потеряны/перепутаны — вызывающий
 * откатывается на поузловой перевод, страница никогда не остаётся сломанной.
 */
export function buildTranslatedFragment(rootClone: Element, translated: string): DocumentFragment | null {
  const doc = rootClone.ownerDocument;
  const segments = collectSegmentElements(rootClone);
  const fragment = doc.createDocumentFragment();

  interface Frame {
    id: number | null;
    nodes: Node[];
  }
  const stack: Frame[] = [{ id: null, nodes: [] }];
  const opened = new Map<number, number>();
  const closed = new Set<number>();
  const atomicUsed = new Set<number>();

  TOKEN_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushText = (raw: string): void => {
    if (raw) stack[stack.length - 1].nodes.push(doc.createTextNode(raw));
  };

  while ((match = TOKEN_RE.exec(translated)) !== null) {
    pushText(translated.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;

    if (match[1] !== undefined) {
      // атомный
      const id = Number(match[1]);
      const segment = segments[id];
      if (!segment || atomicUsed.has(id) || opened.has(id)) return null;
      atomicUsed.add(id);
      stack[stack.length - 1].nodes.push(segment.cloneNode(true));
    } else if (match[3] !== undefined) {
      // открытие парного
      const id = Number(match[3]);
      if (!segments[id] || opened.has(id)) return null;
      opened.set(id, (opened.get(id) ?? 0) + 1);
      stack.push({ id, nodes: [] });
    } else {
      // закрытие парного
      const id = Number(match[2]);
      const frame = stack[stack.length - 1];
      if (frame.id !== id || closed.has(id)) return null;
      stack.pop();
      closed.add(id);
      const wrapper = segments[id].cloneNode(false) as Element;
      for (const n of frame.nodes) wrapper.appendChild(n);
      stack[stack.length - 1].nodes.push(wrapper);
    }
  }
  pushText(translated.slice(lastIndex));

  if (stack.length !== 1) return null;
  if (opened.size !== closed.size) return null;
  // Каждый сегмент обязан встретиться ровно один раз — иначе порядок/состав поехал
  for (let id = 0; id < segments.length; id++) {
    const used = atomicUsed.has(id) ? 1 : (opened.get(id) ?? 0);
    if (used !== 1) return null;
  }

  for (const n of stack[0].nodes) fragment.appendChild(n);
  return fragment;
}
