import { describe, expect, it } from 'vitest';
import { hexToRgba, normalizeHexColor } from '../src/lib/color';

describe('normalizeHexColor', () => {
  it('accepts #rrggbb and lowercases it', () => {
    expect(normalizeHexColor('#FFD54F', '#000000')).toBe('#ffd54f');
    expect(normalizeHexColor('a1b2c3', '#000000')).toBe('#a1b2c3');
  });
  it('expands #rgb shorthand', () => {
    expect(normalizeHexColor('#fff', '#000000')).toBe('#ffffff');
    expect(normalizeHexColor('#0f8', '#000000')).toBe('#00ff88');
  });
  it('rejects garbage and falls back', () => {
    expect(normalizeHexColor('yellow', '#123456')).toBe('#123456');
    expect(normalizeHexColor('#12345', '#123456')).toBe('#123456');
    expect(normalizeHexColor('', '#123456')).toBe('#123456');
    expect(normalizeHexColor(42, '#123456')).toBe('#123456');
    expect(normalizeHexColor(undefined, '#123456')).toBe('#123456');
  });
});

describe('hexToRgba', () => {
  it('converts #rrggbb to rgba with clamped alpha', () => {
    expect(hexToRgba('#0d0d11', 0.88)).toBe('rgba(13, 13, 17, 0.88)');
    expect(hexToRgba('#3ea6ff', 0.2)).toBe('rgba(62, 166, 255, 0.2)');
    expect(hexToRgba('#ffffff', 2)).toBe('rgba(255, 255, 255, 1)');
    expect(hexToRgba('#000000', -1)).toBe('rgba(0, 0, 0, 0)');
  });
  it('falls back gracefully on garbage', () => {
    expect(hexToRgba('nope', 0.5)).toBe('rgba(0, 0, 0, 0.5)');
  });
});
