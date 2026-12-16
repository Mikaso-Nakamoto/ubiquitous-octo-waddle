export type TranslationRenderKind =
  | 'replace'
  | 'bilingual-block'
  | 'bilingual-inline'
  | 'bilingual-stacked';

export interface TranslationRenderInput {
  /** tagName непосредственного родителя текстового узла */
  parentTag: string;
  /** tagName ближайшего контентного предка (P, LI, H1..H6, BLOCKQUOTE, TD...) или null */
  contentTag: string | null;
  /** Текст внутри кнопки, ссылки, пункта меню — перевод стэком снизу, мельче */
  inStackedContext: boolean;
  /** Текст внутри label/summary — заменяем, чтобы не рушить форму */
  inInteractiveContext: boolean;
  /** Длина переводимого текста */
  textLength: number;
}

/**
 * Как именно показать перевод в bilingual-режиме.
 *
 * - `bilingual-stacked` — кнопки и ссылки: оригинал, под ним перевод
 *   мельче шрифтом (отдельной строкой внутри того же элемента)
 * - `bilingual-block` — длинный контент: плашка под оригиналом
 * - `bilingual-inline` — короткий контент: перевод следом за оригиналом
 * - `replace` — подписи полей и короткие служебные строки вне контентных
 *   тегов: плашке там негде жить, она наслаивается на соседние элементы
 */
export function translationRenderKind(input: TranslationRenderInput): TranslationRenderKind {
  if (input.inStackedContext) return 'bilingual-stacked';
  if (input.inInteractiveContext) return 'replace';
  if (input.contentTag) {
    return input.textLength < 60 ? 'bilingual-inline' : 'bilingual-block';
  }
  // Длинный текст в обычном div — почти наверняка проза, оставляем двуязычной инлайн
  if (input.textLength >= 120) return 'bilingual-inline';
  return 'replace';
}
