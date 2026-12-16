export type TranslationRenderKind = 'replace' | 'bilingual-block' | 'bilingual-inline';

export interface TranslationRenderInput {
  /** tagName непосредственного родителя текстового узла */
  parentTag: string;
  /** tagName ближайшего контентного предка (P, LI, H1..H6, BLOCKQUOTE, TD...) или null */
  contentTag: string | null;
  /** Текст внутри ссылки, кнопки, label, пункта меню и подобного интерактива */
  inInteractiveContext: boolean;
  /** Длина переводимого текста */
  textLength: number;
}

/**
 * Как именно показать перевод в bilingual-режиме.
 *
 * Плашка рядом с оригиналом хороша только у настоящего контента: абзацев,
 * заголовков, пунктов списка. У служебных строк (кнопки, ссылки, подписи
 * полей, меню, статусы у инпутов) плашке физически негде жить: родители с
 * фиксированной высотой, флекс-строки и nowrap — перевод начинает
 * наслаиваться на соседние элементы и вываливаться за рамки. Такие места
 * в bilingual-режиме просто заменяем, как в обычном режиме.
 *
 * - `replace` — интерактив и короткие служебные строки вне контентных тегов
 * - `bilingual-inline` — короткий контент: перевод следом за оригиналом
 * - `bilingual-block` — длинный контент: плашка под оригиналом
 */
export function translationRenderKind(input: TranslationRenderInput): TranslationRenderKind {
  if (input.inInteractiveContext) return 'replace';
  if (input.contentTag) {
    return input.textLength < 60 ? 'bilingual-inline' : 'bilingual-block';
  }
  // Длинный текст в обычном div — почти наверняка проза, оставляем двуязычной инлайн
  if (input.textLength >= 120) return 'bilingual-inline';
  return 'replace';
}
