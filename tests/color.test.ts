import { describe, expect, it } from 'vitest';
import { hexToRgba, normalizeHexColor, parseCssColor } from '../src/lib/color';

describe('parseCssColor', () => {
  it('parses hex with and without hash', () => {
    expect(parseCssColor('#ffd54f')).toBe('#ffd54f');
    expect(parseCssColor('ffd54f')).toBe('#ffd54f');
    expect(parseCssColor('#FFF')).toBe('#ffffff');
    expect(parseCssColor('#0f8')).toBe('#00ff88');
    expect(parseCssColor('#FFD54F')).toBe('#ffd54f');
    expect(parseCssColor('  #abc  ')).toBe('#aabbcc');
  });

  it('ignores hex alpha (opaque storage)', () => {
    expect(parseCssColor('#ffffff80')).toBe('#ffffff');
    expect(parseCssColor('#abcd')).toBe('#aabbcc');
  });

  it('parses rgb() in all syntaxes', () => {
    expect(parseCssColor('rgb(255, 213, 79)')).toBe('#ffd54f');
    expect(parseCssColor('rgb(255 213 79)')).toBe('#ffd54f');
    expect(parseCssColor('rgb(255,213,79)')).toBe('#ffd54f');
    expect(parseCssColor('rgb(100%, 83.5%, 31%)')).toBe('#ffd54f');
  });

  it('parses rgba() and drops alpha', () => {
    expect(parseCssColor('rgba(255, 213, 79, 0.32)')).toBe('#ffd54f');
    expect(parseCssColor('rgba(255 213 79 / 32%)')).toBe('#ffd54f');
    expect(parseCssColor('rgb(255 213 79 / 0.5)')).toBe('#ffd54f');
  });

  it('parses hsl()/hsla()', () => {
    expect(parseCssColor('hsl(0, 0%, 0%)')).toBe('#000000');
    expect(parseCssColor('hsl(0, 0%, 100%)')).toBe('#ffffff');
    expect(parseCssColor('hsl(120, 100%, 50%)')).toBe('#00ff00');
    expect(parseCssColor('hsl(45, 89%, 63%)')).toBe('#f5cb4d'); // verified vs reference (245,203,77)
    expect(parseCssColor('hsla(120 100% 50% / 40%)')).toBe('#00ff00');
  });

  it('parses named colors', () => {
    expect(parseCssColor('yellow')).toBe('#ffff00');
    expect(parseCssColor('tomato')).toBe('#ff6347');
    expect(parseCssColor('rebeccapurple')).toBe('#663399');
    expect(parseCssColor('LightSteelBlue')).toBe('#b0c4de');
    expect(parseCssColor('grey')).toBe('#808080');
  });

  it('parses bare RGB triplets', () => {
    expect(parseCssColor('152, 251, 152')).toBe('#98fb98');
    expect(parseCssColor('152,251,152')).toBe('#98fb98');
    expect(parseCssColor('152 251 152')).toBe('#98fb98');
    expect(parseCssColor('255 213 79')).toBe('#ffd54f');
    expect(parseCssColor('255, 213, 79, 0.5')).toBe('#ffd54f'); // alpha ignored
    expect(parseCssColor('100% 83.5% 31%')).toBe('#ffd54f');
    expect(parseCssColor('152, 251')).toBeNull();
    expect(parseCssColor('300, 0, 0')).toBe('#ff0000'); // clamped like rgb()
  });

  it('rejects garbage', () => {
    expect(parseCssColor('not-a-color')).toBeNull();
    expect(parseCssColor('#12345')).toBeNull();
    expect(parseCssColor('rgb(1,2)')).toBeNull();
    expect(parseCssColor('hsl(10, 10, 10)')).toBeNull();
    expect(parseCssColor('')).toBeNull();
  });
});

describe('normalizeHexColor', () => {
  it('normalizes anything supported to #rrggbb', () => {
    expect(normalizeHexColor('#FFD54F', '#000000')).toBe('#ffd54f');
    expect(normalizeHexColor('tomato', '#000000')).toBe('#ff6347');
    expect(normalizeHexColor('rgb(10, 20, 30)', '#000000')).toBe('#0a141e');
  });
  it('rejects garbage and falls back', () => {
    expect(normalizeHexColor('blah', '#123456')).toBe('#123456');
    expect(normalizeHexColor(42, '#123456')).toBe('#123456');
    expect(normalizeHexColor(undefined, '#123456')).toBe('#123456');
  });
});

describe('hexToRgba', () => {
  it('converts to rgba with clamped alpha', () => {
    expect(hexToRgba('#0d0d11', 0.88)).toBe('rgba(13, 13, 17, 0.88)');
    expect(hexToRgba('#3ea6ff', 0.2)).toBe('rgba(62, 166, 255, 0.2)');
    expect(hexToRgba('#ffffff', 2)).toBe('rgba(255, 255, 255, 1)');
    expect(hexToRgba('#000000', -1)).toBe('rgba(0, 0, 0, 0)');
    expect(hexToRgba('tomato', 0.5)).toBe('rgba(255, 99, 71, 0.5)');
  });
  it('falls back gracefully on garbage', () => {
    expect(hexToRgba('nope', 0.5)).toBe('rgba(0, 0, 0, 0.5)');
  });
});
