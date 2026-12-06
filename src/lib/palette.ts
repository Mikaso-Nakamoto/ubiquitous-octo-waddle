/**
 * Extracts a small "video tones" palette from thumbnail pixels.
 * Used by the fullscreen right-edge wall glow so it bathes the edge
 * in colors from the actual video instead of a generic tint.
 *
 * Pure functions over raw RGBA pixels (unit-testable, no DOM needed).
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface VideoPalette {
  /** Most vibrant representative color (crest of the waves) */
  accent: Rgb;
  /** Very dark version of the ambient tone (wave troughs / falloff) */
  deep: Rgb;
  /** Mid-tone between average and accent (wave shoulders) */
  soft: Rgb;
}

export function rgbToCss(c: Rgb): string {
  const r = Math.max(0, Math.min(255, Math.round(c.r)));
  const g = Math.max(0, Math.min(255, Math.round(c.g)));
  const b = Math.max(0, Math.min(255, Math.round(c.b)));
  return `rgb(${r}, ${g}, ${b})`;
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({
  r: a.r + (b.r - a.r) * t,
  g: a.g + (b.g - a.g) * t,
  b: a.b + (b.b - a.b) * t,
});

const scale = (c: Rgb, factor: number, min = 0, max = 255): Rgb => ({
  r: Math.max(min, Math.min(max, c.r * factor)),
  g: Math.max(min, Math.min(max, c.g * factor)),
  b: Math.max(min, Math.min(max, c.b * factor)),
});

const meanRgb = (pixels: Rgb[]): Rgb => {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const p of pixels) {
    r += p.r;
    g += p.g;
    b += p.b;
  }
  const n = Math.max(1, pixels.length);
  return { r: r / n, g: g / n, b: b / n };
};

export const FALLBACK_PALETTE: VideoPalette = {
  accent: { r: 255, g: 122, b: 82 },
  deep: { r: 30, g: 14, b: 12 },
  soft: { r: 140, g: 66, b: 48 },
};

/**
 * @param data RGBA pixel buffer (row-major)
 * @param width thumbnail width in px
 * @param height thumbnail height in px
 */
export function extractPalette(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): VideoPalette {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return { ...FALLBACK_PALETTE };
  }

  const scored: Array<{ c: Rgb; score: number }> = [];

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const alpha = data[o + 3];
    if (alpha < 128) continue;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    sumR += r;
    sumG += g;
    sumB += b;
    count += 1;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const val = max / 255;
    const sat = max === 0 ? 0 : delta / max;
    // Keep vivid, non-clipped pixels as accent candidates
    if (sat > 0.2 && val > 0.18 && val < 0.98 && delta > 22) {
      scored.push({ c: { r, g, b }, score: sat * (0.35 + 0.65 * val) });
    }
  }

  if (count === 0) return { ...FALLBACK_PALETTE };

  const mean: Rgb = { r: sumR / count, g: sumG / count, b: sumB / count };

  let accent: Rgb;
  if (scored.length >= 10) {
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, Math.max(6, Math.floor(scored.length / 3)));
    accent = meanRgb(top.map((s) => s.c));
    // Guarantee the accent reads on dark backgrounds
    const luminance = (0.2126 * accent.r + 0.7152 * accent.g + 0.0722 * accent.b) / 255;
    if (luminance < 0.28) {
      accent = mix(accent, { r: 255, g: 255, b: 255 }, 0.22);
    }
  } else if (scored.length > 0) {
    accent = meanRgb(scored.map((s) => s.c));
  } else {
    // Desaturated / dark footage — lift the mean into a readable glow tone
    const luminance = (0.2126 * mean.r + 0.7152 * mean.g + 0.0722 * mean.b) / 255;
    accent =
      luminance < 0.35 ? mix(scale(mean, 1.6, 30, 255), { r: 255, g: 235, b: 220 }, 0.18) : scale(mean, 1.25 + 0.35 * (1 - luminance), 60, 255);
  }

  const deep = scale(mix(mean, accent, 0.18), 0.34, 8, 255);
  const soft = mix(accent, mean, 0.45);

  return { accent, deep, soft };
}
