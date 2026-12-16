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
/**
 * Куда именно ставить перевод кнопки/ссылки:
 * - `side` — сбоку в той же кнопке/ссылке, мельче и с отступом. Для ссылок
 *   внутри предложений и заголовков (иначе блок под ссылкой роняет скобки и
 *   рвёт фразу) и для flex-кнопок/навигации, где «вниз» физически некуда.
 * - `below` — второй строкой под оригиналом (футер-ссылки, обычные кнопки).
 */
export function stackedPlacement(input: {
  contentTag: string | null;
  interactiveDisplay: string;
  /** Жирный/крупный текст: заголовок, набранный обычным div, а не h-тегом */
  emphasized?: boolean;
}): 'side' | 'below' {
  if (input.contentTag) return 'side';
  if (input.emphasized) return 'side';
  if (/flex|grid/.test(input.interactiveDisplay)) return 'side';
  return 'below';
}

/**
 * Куда вставлять переведённый блок в bilingual:
 * - `inner` — внутрь того же блока под его содержимое. Если вставить
 *   соседним элементом во flex/grid-ряд, перевод уедет вправо колонкой
 *   и налезет на соседей (футеры, карточки, статусные строки).
 * - `sibling` — отдельным блоком после оригинала в обычном потоке.
 */
export function blockBilingualPlacement(input: {
  parentDisplay: string;
  selfDisplay: string;
}): 'inner' | 'sibling' {
  if (/flex|grid/.test(input.parentDisplay) || /flex|grid/.test(input.selfDisplay)) return 'inner';
  return 'sibling';
}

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
