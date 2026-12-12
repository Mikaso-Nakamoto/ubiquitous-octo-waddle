/**
 * Готовые согласованные тёмные темы оформления панели «Конспект» и подсветки.
 * Тема — это атомарный набор ключей; применяется через тот же setAndSave,
 * что и ручные правки, поэтому предпросмотр подсвечивается сам.
 */
import type { ExtensionSettings } from '../types/settings';

export const THEME_KEYS = [
  'enHighlightColor',
  'ruHighlightColor',
  'panelBgColor',
  'panelBgOpacity',
  'panelRuTextColor',
  'panelEnTextColor',
  'tsTextColor',
  'tsPillBgColor',
] as const;

export type ThemeKey = (typeof THEME_KEYS)[number];
export type ThemePatch = Pick<ExtensionSettings, ThemeKey>;

export interface ThemeDef {
  id: string;
  name: string;
  /** Краткая подсказка в title кнопки */
  hint: string;
  patch: ThemePatch;
}

export const THEMES: ThemeDef[] = [
  {
    id: 'classic',
    name: 'Классика',
    hint: 'Тёмная панель, тёплый янтарь, синий тайм-код — как в исходной сборке',
    patch: {
      enHighlightColor: '#ffd54f',
      ruHighlightColor: '#ffd54f',
      panelBgColor: '#0d0d11',
      panelBgOpacity: 0.88,
      panelRuTextColor: '#f1f1f1',
      panelEnTextColor: '#a9a9a9',
      tsTextColor: '#3ea6ff',
      tsPillBgColor: '#3ea6ff',
    },
  },
  {
    id: 'mono',
    name: 'Монохром',
    hint: 'Чёрный фон, белый текст и белая подсветка — без цветных акцентов',
    patch: {
      enHighlightColor: '#ffffff',
      ruHighlightColor: '#ffffff',
      panelBgColor: '#000000',
      panelBgOpacity: 0.92,
      panelRuTextColor: '#ffffff',
      panelEnTextColor: '#b3b3b3',
      tsTextColor: '#ffffff',
      tsPillBgColor: '#ffffff',
    },
  },
  {
    id: 'midnight',
    name: 'Полночь',
    hint: 'Сине-стальной фон, ледяной голубой акцент',
    patch: {
      enHighlightColor: '#7dd3fc',
      ruHighlightColor: '#7dd3fc',
      panelBgColor: '#0f1622',
      panelBgOpacity: 0.9,
      panelRuTextColor: '#e8edf6',
      panelEnTextColor: '#93a3bc',
      tsTextColor: '#8ab4f8',
      tsPillBgColor: '#8ab4f8',
    },
  },
  {
    id: 'emerald',
    name: 'Изумруд',
    hint: 'Тёмный зеленовато-серый фон, мятный акцент',
    patch: {
      enHighlightColor: '#6ee7b7',
      ruHighlightColor: '#6ee7b7',
      panelBgColor: '#0d1712',
      panelBgOpacity: 0.9,
      panelRuTextColor: '#e8f4ec',
      panelEnTextColor: '#95b3a2',
      tsTextColor: '#34d399',
      tsPillBgColor: '#34d399',
    },
  },
  {
    id: 'ember',
    name: 'Янтарь и графит',
    hint: 'Тёплый графит, глубокий янтарный акцент',
    patch: {
      enHighlightColor: '#fbbf24',
      ruHighlightColor: '#fbbf24',
      panelBgColor: '#171310',
      panelBgOpacity: 0.9,
      panelRuTextColor: '#f4ece3',
      panelEnTextColor: '#b5a795',
      tsTextColor: '#f59e0b',
      tsPillBgColor: '#f59e0b',
    },
  },
  {
    id: 'violet',
    name: 'Ультрафиолет',
    hint: 'Фиолетовая мгла, мягкий сиреневый акцент',
    patch: {
      enHighlightColor: '#c4b5fd',
      ruHighlightColor: '#c4b5fd',
      panelBgColor: '#141124',
      panelBgOpacity: 0.9,
      panelRuTextColor: '#edeafa',
      panelEnTextColor: '#a29cc6',
      tsTextColor: '#a78bfa',
      tsPillBgColor: '#a78bfa',
    },
  },
];

/** Тема, чьи ключи точно совпадают с текущими настройками; иначе null (ручная подгонка) */
export function findMatchingThemeId(
  s: Pick<ExtensionSettings, ThemeKey>,
): string | null {
  for (const theme of THEMES) {
    const match = THEME_KEYS.every((key) => {
      const a = s[key];
      const b = theme.patch[key];
      if (typeof a === 'number' && typeof b === 'number') {
        return Math.abs(a - b) < 0.005;
      }
      return String(a).toLowerCase() === String(b).toLowerCase();
    });
    if (match) return theme.id;
  }
  return null;
}
