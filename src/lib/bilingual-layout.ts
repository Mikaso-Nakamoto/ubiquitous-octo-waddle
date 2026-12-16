const BLOCK_TEXT_TAGS = new Set([
  'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'DD', 'DT', 'FIGCAPTION', 'TD',
]);

export interface BilingualPlacementInput {
  /** tagName непосредственного родителя текстового узла */
  parentTag: string;
  /** Текст находится внутри ссылки / кнопки / label / другого интерактивного или инлайн-контекста */
  inInlineContext: boolean;
  /** Длина переводимого текста */
  textLength: number;
}

/**
 * Куда ставить bilingual-перевод.
 * - `block`: отдельным блоком под оригиналом — только для настоящих абзацев,
 *   заголовков и длинных пунктов списка. Не раздувает мелкую вёрстку.
 * - `inline`: следом за оригиналом в той же строке — подписи форм, кнопки,
 *   пункты меню, радиокнопки и короткие фразы на сложных формах не «разъезжаются».
 */
export function bilingualPlacement(input: BilingualPlacementInput): 'block' | 'inline' {
  if (input.inInlineContext) return 'inline';
  if (!BLOCK_TEXT_TAGS.has(input.parentTag)) return 'inline';
  // Короткий пункт списка/ячейка таблички блоком выглядит как ярлык на всю ширину — только инлайн
  if (input.textLength < 60) return 'inline';
  return 'block';
}
