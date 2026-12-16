import { describe, expect, it } from 'vitest';
import {
  blendColors,
  buildAdaptivePalette,
  contrastRatio,
  extractFirstCssColor,
  isDarkColor,
  parseCssColor,
  relativeLuminance,
} from '../src/lib/adaptive-color';

describe('parseCssColor', () => {
  it('парсит rgb/rgba из getComputedStyle', () => {
    expect(parseCssColor('rgb(20, 20, 25)')).toEqual({ r: 20, g: 20, b: 25, a: 1 });
    expect(parseCssColor('rgba(20, 20, 25, 0.5)')?.a).toBe(0.5);
  });
  it('transparent и мусор — null', () => {
    expect(parseCssColor('transparent')).toBeNull();
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor('none')).toBeNull();
    expect(parseCssColor(null)).toBeNull();
  });
});

describe('buildAdaptivePalette', () => {
  it('тёмная страница: фон перевода — едва заметная вуаль поверх фона, без своего цвета', () => {
    const p = buildAdaptivePalette({ r: 12, g: 12, b: 15, a: 1 }, { r: 242, g: 242, b: 242, a: 1 });
    expect(p.isDark).toBe(true);
    // 12 + 0.09 * (242-12) ≈ 33
    expect(p.background).toBe('rgb(33, 33, 35)');
    const bg = parseCssColor(p.background)!;
    expect(relativeLuminance(bg)).toBeGreaterThan(relativeLuminance({ r: 12, g: 12, b: 15, a: 1 }));
    expect(relativeLuminance(bg)).toBeLessThan(0.05); // всё ещё тёмный, плашка не светится
  });
  it('светлая страница: остаётся светлой', () => {
    const p = buildAdaptivePalette({ r: 255, g: 255, b: 255, a: 1 }, { r: 20, g: 20, b: 25, a: 1 });
    expect(p.isDark).toBe(false);
    expect(isDarkColor(parseCssColor(p.background)!)).toBe(false);
  });
  it('без данных — тёмный фолбэк', () => {
    expect(buildAdaptivePalette(null, null).isDark).toBe(true);
  });
  it('белое на белом не превращается в сплошной белый прямоугольник', () => {
    const p = buildAdaptivePalette({ r: 255, g: 255, b: 255, a: 1 }, { r: 255, g: 255, b: 255, a: 1 });
    const bg = parseCssColor(p.background)!;
    const fg = parseCssColor(p.color)!;
    expect(p.isDark).toBe(true); // фон синтезирован от белого текста — тёмная вуаль
    expect(contrastRatio(bg, fg)).toBeGreaterThanOrEqual(4.5);
  });
  it('чёрное на чёрном (кнопка Sign in) — аналогично в обратную сторону', () => {
    const p = buildAdaptivePalette({ r: 0, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 0, a: 1 });
    const bg = parseCssColor(p.background)!;
    const fg = parseCssColor(p.color)!;
    expect(p.isDark).toBe(false);
    expect(contrastRatio(bg, fg)).toBeGreaterThanOrEqual(4.5);
  });
  it('extractFirstCssColor вытаскивает цвет из градиента', () => {
    expect(extractFirstCssColor('linear-gradient(rgb(24, 24, 28), rgb(10, 10, 12))')).toEqual({
      r: 24, g: 24, b: 28, a: 1,
    });
    expect(extractFirstCssColor('none')).toBeNull();
  });
  it('blendColors не выходит за 0..255 и долю 0..1', () => {
    expect(blendColors({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 }, 5)).toEqual({
      r: 255, g: 255, b: 255, a: 1,
    });
  });
});
