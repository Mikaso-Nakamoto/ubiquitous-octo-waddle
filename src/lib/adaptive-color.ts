export interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Разбирает `rgb()`, `rgba()` и `transparent` из getComputedStyle. Hex сюда не приходит. */
export function parseCssColor(value: string | null | undefined): RgbColor | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'transparent') return null;
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (!m) return null;
  let a = 1;
  if (m[4] !== undefined) a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  if (![m[1], m[2], m[3]].every((n) => Number.isFinite(Number(n))) || !Number.isFinite(a)) return null;
  return {
    r: Math.min(255, Math.max(0, Math.round(Number(m[1])))),
    g: Math.min(255, Math.max(0, Math.round(Number(m[2])))),
    b: Math.min(255, Math.max(0, Math.round(Number(m[3])))),
    a: Math.min(1, Math.max(0, a)),
  };
}

/** Смешать `from` в сторону `to` на долю t (0..1). Альфа игнорируется — работаем с непрозрачными. */
export function blendColors(from: RgbColor, to: RgbColor, t: number): RgbColor {
  const k = Math.min(1, Math.max(0, t));
  const mix = (a: number, b: number) => Math.round(a + (b - a) * k);
  return { r: mix(from.r, to.r), g: mix(from.g, to.g), b: mix(from.b, to.b), a: 1 };
}

/** Относительная яркость WCAG 2.x */
export function relativeLuminance(color: RgbColor): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

export function isDarkColor(color: RgbColor): boolean {
  return relativeLuminance(color) < 0.25;
}

export function toCssRgb(color: RgbColor): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

export interface AdaptivePalette {
  background: string;
  color: string;
  border: string;
  isDark: boolean;
}

export const FALLBACK_DARK_BG: RgbColor = { r: 18, g: 18, b: 23, a: 1 };
export const FALLBACK_DARK_FG: RgbColor = { r: 242, g: 242, b: 242, a: 1 };
export const FALLBACK_LIGHT_BG: RgbColor = { r: 255, g: 255, b: 255, a: 1 };
export const FALLBACK_LIGHT_FG: RgbColor = { r: 24, g: 24, b: 28, a: 1 };

/**
 * Палитра перевода под конкретное место страницы — НИКАКОГО фирменного цвета.
 * Фон перевода = реальный фон страницы, слегка утянутый к цвету её текста;
 * текст = реальный цвет текста, слегка смягчённый к фону; рамка ещё слабее.
 * На тёмной теме получается едва заметная «вуаль» поверх фона, на светлой — то же.
 */
export function buildAdaptivePalette(
  pageBg: RgbColor | null,
  pageFg: RgbColor | null,
): AdaptivePalette {
  const bg = pageBg ?? FALLBACK_DARK_BG;
  const fg = pageFg ?? (isDarkColor(bg) ? FALLBACK_DARK_FG : FALLBACK_LIGHT_FG);
  const dark = isDarkColor(bg);
  return {
    background: toCssRgb(blendColors(bg, fg, dark ? 0.09 : 0.07)),
    color: toCssRgb(blendColors(fg, bg, dark ? 0.14 : 0.08)),
    border: toCssRgb(blendColors(bg, fg, dark ? 0.22 : 0.18)),
    isDark: dark,
  };
}
