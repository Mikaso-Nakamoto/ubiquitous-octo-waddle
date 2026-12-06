import { describe, expect, it } from 'vitest';
import { normalizeHexColor } from '../src/lib/color';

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
