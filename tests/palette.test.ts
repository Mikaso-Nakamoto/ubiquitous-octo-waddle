import { describe, expect, it } from 'vitest';
import { FALLBACK_PALETTE, extractPalette, rgbToCss } from '../src/lib/palette';

function makeThumb(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const [r, g, b, a] = fill(x, y);
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return data;
}

describe('extractPalette', () => {
  it('pulls a vivid accent out of a saturated thumbnail', () => {
    const data = makeThumb(48, 27, (x) => {
      // Left third vivid orange-red, rest near-black with slight noise
      return x < 16 ? [226, 54, 24, 255] : [18, 20, 26, 255];
    });
    const palette = extractPalette(data, 48, 27);
    expect(palette.accent.r).toBeGreaterThan(150);
    expect(palette.accent.r).toBeGreaterThan(palette.accent.b);
    const lum = (c: { r: number; g: number; b: number }) =>
      0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(lum(palette.accent)).toBeGreaterThan(lum(palette.deep));
    expect(lum(palette.soft)).toBeGreaterThan(lum(palette.deep));
  });

  it('handles a fully desaturated (grayscale) thumbnail without NaN', () => {
    const data = makeThumb(32, 18, () => [96, 96, 96, 255]);
    const palette = extractPalette(data, 32, 18);
    for (const channel of [palette.accent.r, palette.accent.g, palette.accent.b]) {
      expect(Number.isFinite(channel)).toBe(true);
    }
    // Accent lifted above the deep tone
    const lum = (c: { r: number; g: number; b: number }) =>
      0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(lum(palette.accent)).toBeGreaterThanOrEqual(lum(palette.deep));
  });

  it('returns the fallback palette when there are no usable pixels', () => {
    const data = makeThumb(8, 8, () => [0, 0, 0, 0]);
    const palette = extractPalette(data, 8, 8);
    expect(palette).toEqual(FALLBACK_PALETTE);
  });

  it('returns the fallback palette for malformed buffers', () => {
    expect(extractPalette(new Uint8ClampedArray(3), 10, 10)).toEqual(FALLBACK_PALETTE);
  });
});

describe('rgbToCss', () => {
  it('rounds and clamps channels', () => {
    expect(rgbToCss({ r: 1.4, g: 259.6, b: -3 })).toBe('rgb(1, 255, 0)');
  });
});
