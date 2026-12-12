import { describe, expect, it } from 'vitest';
import { THEMES, THEME_KEYS, findMatchingThemeId } from '../src/lib/themes';
import { parseCssColor } from '../src/lib/color';
import { DEFAULT_SETTINGS } from '../src/types/settings';

describe('themes', () => {
  it('has unique ids', () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every theme defines the full THEME_KEYS set', () => {
    for (const theme of THEMES) {
      for (const key of THEME_KEYS) {
        expect(theme.patch[key], `${theme.id}.${key}`).toBeDefined();
      }
    }
  });

  it('every theme color is a valid CSS color', () => {
    for (const theme of THEMES) {
      for (const [key, value] of Object.entries(theme.patch)) {
        if (key === 'panelBgOpacity') continue;
        expect(parseCssColor(String(value)), `${theme.id}.${key}`).not.toBeNull();
      }
    }
  });

  it('opacity stays within 0..1', () => {
    for (const theme of THEMES) {
      expect(theme.patch.panelBgOpacity).toBeGreaterThan(0);
      expect(theme.patch.panelBgOpacity).toBeLessThanOrEqual(1);
    }
  });

  it('classic theme matches DEFAULT_SETTINGS exactly', () => {
    const classic = THEMES.find((t) => t.id === 'classic');
    expect(classic).toBeDefined();
    for (const key of THEME_KEYS) {
      expect(classic!.patch[key], key).toEqual(DEFAULT_SETTINGS[key]);
    }
  });

  it('findMatchingThemeId maps defaults to classic', () => {
    expect(findMatchingThemeId(DEFAULT_SETTINGS)).toBe('classic');
  });

  it('findMatchingThemeId maps each theme patch back to its id', () => {
    for (const theme of THEMES) {
      expect(findMatchingThemeId({ ...DEFAULT_SETTINGS, ...theme.patch })).toBe(theme.id);
    }
  });

  it('findMatchingThemeId returns null after a manual tweak', () => {
    expect(findMatchingThemeId({ ...DEFAULT_SETTINGS, tsTextColor: '#123456' })).toBeNull();
  });
});
