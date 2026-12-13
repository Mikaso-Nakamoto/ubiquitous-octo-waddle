import { loadSettings, saveSettings } from '../../lib/storage';
import { hexToRgba, parseCssColor } from '../../lib/color';
import { computeWordTimings, currentWordIndex } from '../../lib/word-timing';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type WordHighlightMode,
} from '../../types/settings';
import { THEMES, findMatchingThemeId, type ThemePatch } from '../../lib/themes';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} not found`);
  return el as T;
}

const EN_TEXT = "Recognize that AI isn't just a tool.";
const RU_TEXT = 'ИИ — это не просто инструмент.';
const CUE_MS = 4600;
const HOLD_MS = 800;
const MODE_NAMES: Record<WordHighlightMode, string> = {
  both: 'Оба языка',
  en: 'Только английский',
  ru: 'Только русский',
  off: 'Выключено',
};

const modeRadios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="wh-mode"]'),
);
const savedFlash = $<HTMLSpanElement>('saved-flash');
const pvEn = $<HTMLDivElement>('pv-en');
const pvRu = $<HTMLDivElement>('pv-ru');
const pvModeName = $<HTMLSpanElement>('pv-mode-name');
const pvSubtitle = $<HTMLDivElement>('pv-subtitle');
const hlColors = $<HTMLDivElement>('hl-colors');
const panelColors = $<HTMLDivElement>('panel-colors');
const panelOpacityRange = $<HTMLInputElement>('panel-opacity-range');
const panelOpacityValue = $<HTMLSpanElement>('panel-opacity-value');
const subsOpacityRange = $<HTMLInputElement>('subs-opacity-range');
const subsOpacityValue = $<HTMLSpanElement>('subs-opacity-value');
const resetAll = $<HTMLButtonElement>('reset-all');
const resetSubsPos = $<HTMLButtonElement>('reset-subs-pos');
const themesContainer = $<HTMLDivElement>('themes');

let settings: ExtensionSettings;

// ---------- Color rows (config-driven) ----------
type ColorKey =
  | 'enHighlightColor'
  | 'ruHighlightColor'
  | 'panelBgColor'
  | 'panelRuTextColor'
  | 'panelEnTextColor'
  | 'tsTextColor'
  | 'tsPillBgColor';

interface ColorRowDef {
  key: ColorKey;
  label: string;
  container: HTMLElement;
}

const colorRows: Array<{
  key: ColorKey;
  color: HTMLInputElement;
  hex: HTMLInputElement;
  fill: HTMLSpanElement;
}> = [];

function buildColorRow(def: ColorRowDef): void {
  const row = document.createElement('div');
  row.className = 'crow';
  row.dataset.flash = def.key;

  const swatch = document.createElement('label');
  swatch.className = 'swatch';
  const color = document.createElement('input');
  color.type = 'color';
  color.value = DEFAULT_SETTINGS[def.key];
  color.setAttribute('aria-label', def.label);
  const fill = document.createElement('span');
  fill.className = 'swatch-fill';
  swatch.append(color, fill);

  const meta = document.createElement('div');
  meta.className = 'color-meta';
  const name = document.createElement('span');
  name.className = 'color-name';
  name.textContent = def.label;
  const hex = document.createElement('input');
  hex.type = 'text';
  hex.className = 'hex';
  hex.maxLength = 64;
  hex.spellcheck = false;
  hex.value = DEFAULT_SETTINGS[def.key];
  hex.placeholder = '#98fb98 · 152, 251, 152 · rgb(255 213 79)';
  hex.title =
    'Любой CSS-цвет: #fff, #ffd54f, RRGGBB, 152, 251, 152, rgb(255 213 79), rgba(…), hsl(45 89% 63%), tomato, lightsteelblue…';
  hex.setAttribute('aria-label', `Цвет — ${def.label}`);
  hex.addEventListener('focus', () => hex.select());
  hex.addEventListener('click', () => hex.select());
  meta.append(name, hex);

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'color-reset';
  reset.textContent = 'Сброс';
  reset.title = `Вернуть ${DEFAULT_SETTINGS[def.key]}`;

  row.append(swatch, meta, reset);
  def.container.appendChild(row);

  color.addEventListener('input', () => {
    void setAndSave({ [def.key]: color.value } as Partial<ExtensionSettings>);
  });
  hex.addEventListener('change', () => {
    const probe = parseCssColor(hex.value);
    if (!probe) {
      hex.classList.add('invalid');
      window.setTimeout(() => {
        hex.classList.remove('invalid');
        hex.value = settings[def.key];
      }, 900);
      return;
    }
    hex.classList.remove('invalid');
    hex.value = probe;
    if (probe !== settings[def.key]) {
      void setAndSave({ [def.key]: probe } as Partial<ExtensionSettings>);
    } else {
      syncForm();
    }
  });
  reset.addEventListener('click', () => {
    void setAndSave({ [def.key]: DEFAULT_SETTINGS[def.key] } as Partial<ExtensionSettings>);
  });

  colorRows.push({ key: def.key, color, hex, fill });
}

buildColorRow({ key: 'enHighlightColor', label: 'Подсветка — английская строка', container: hlColors });
buildColorRow({ key: 'ruHighlightColor', label: 'Подсветка — русская строка', container: hlColors });

buildColorRow({ key: 'panelBgColor', label: 'Фон окна', container: panelColors });
buildColorRow({ key: 'panelRuTextColor', label: 'Текст — русский', container: panelColors });
buildColorRow({ key: 'panelEnTextColor', label: 'Текст — английский', container: panelColors });
buildColorRow({ key: 'tsTextColor', label: 'Тайм-код — цифры', container: panelColors });
buildColorRow({ key: 'tsPillBgColor', label: 'Тайм-код — фон', container: panelColors });

// ---------- Темы (готовые согласованные оформления) ----------
const themeButtons: Array<{ id: string; button: HTMLButtonElement }> = [];

for (const theme of THEMES) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'theme';
  button.dataset.theme = theme.id;
  button.setAttribute('aria-pressed', 'false');
  button.title = theme.hint;

  const dots = document.createElement('span');
  dots.className = 'theme-dots';
  dots.setAttribute('aria-hidden', 'true');
  for (const dot of [
    theme.patch.panelBgColor,
    theme.patch.panelRuTextColor,
    theme.patch.panelEnTextColor,
    theme.patch.enHighlightColor,
    theme.patch.tsTextColor,
  ]) {
    const d = document.createElement('span');
    d.className = 'theme-dot';
    d.style.background = dot;
    dots.appendChild(d);
  }

  const name = document.createElement('span');
  name.className = 'theme-name';
  name.textContent = theme.name;

  button.append(dots, name);
  button.addEventListener('click', () => {
    void setAndSave({ ...theme.patch } as ThemePatch & Partial<ExtensionSettings>);
  });
  themesContainer.appendChild(button);
  themeButtons.push({ id: theme.id, button });
}

// ---------- Preview construction ----------
interface PreviewLine {
  spans: HTMLSpanElement[];
  timings: ReturnType<typeof computeWordTimings>;
}

function buildLine(container: HTMLElement, text: string): PreviewLine {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const timings = computeWordTimings(text, 0, CUE_MS);
  const spans: HTMLSpanElement[] = [];
  words.forEach((word, i) => {
    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = word;
    container.appendChild(w);
    if (i < words.length - 1) container.appendChild(document.createTextNode(' '));
    spans.push(w);
  });
  return { spans, timings };
}

const enLine = buildLine(pvEn, EN_TEXT);
const ruLine = buildLine(pvRu, RU_TEXT);

function applyPreviewHighlight(enIdx: number, ruIdx: number): void {
  const mode = settings.wordHighlight;
  const apply = (line: PreviewLine, lineName: 'en' | 'ru', idx: number) => {
    const enabled = mode === 'both' || mode === lineName;
    line.spans.forEach((s, i) => s.classList.toggle('hl', enabled && i === idx));
  };
  apply(enLine, 'en', enIdx);
  apply(ruLine, 'ru', ruIdx);
}

/** Push every color/opacity into the previews (через CSS-переменные на :root) */
function applyPreviewChrome(): void {
  const root = document.documentElement;
  root.style.setProperty('--wh-en', settings.enHighlightColor);
  root.style.setProperty('--wh-ru', settings.ruHighlightColor);
  root.style.setProperty('--pn-panel-bg', hexToRgba(settings.panelBgColor, settings.panelBgOpacity));
  root.style.setProperty('--pn-ru', settings.panelRuTextColor);
  root.style.setProperty('--pn-en', settings.panelEnTextColor);
  root.style.setProperty('--pn-ts-text', settings.tsTextColor);
  root.style.setProperty('--pn-ts-bg', hexToRgba(settings.tsPillBgColor, 0.2));
  pvSubtitle.style.backgroundColor = `rgba(8, 8, 8, ${settings.bgOpacity})`;
}

// ---------- Form sync ----------
function syncForm(): void {
  for (const r of modeRadios) r.checked = r.value === settings.wordHighlight;
  pvModeName.textContent = MODE_NAMES[settings.wordHighlight];
  for (const row of colorRows) {
    const v = settings[row.key];
    row.color.value = v;
    row.hex.value = v;
    row.hex.classList.remove('invalid');
    row.fill.style.background = v;
  }
  const panelPct = Math.round(settings.panelBgOpacity * 100);
  panelOpacityRange.value = String(panelPct);
  panelOpacityValue.textContent = `${panelPct}%`;
  const subsPct = Math.round(settings.bgOpacity * 100);
  subsOpacityRange.value = String(subsPct);
  subsOpacityValue.textContent = `${subsPct}%`;
  const activeThemeId = findMatchingThemeId(settings);
  for (const { id, button } of themeButtons) {
    button.setAttribute('aria-pressed', String(id === activeThemeId));
  }
  applyPreviewChrome();
}

let flashTimer: number | undefined;
function flashSaved(): void {
  savedFlash.classList.add('show');
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => savedFlash.classList.remove('show'), 1500);
}

/** Если правится то, что видно в транскрипте — открыть вкладку «Транскрипт» в предпросмотре */
const TRANSCRIPT_KEYS = new Set([
  'wordHighlight',
  'enHighlightColor',
  'ruHighlightColor',
  'panelRuTextColor',
  'panelEnTextColor',
  'tsTextColor',
  'tsPillBgColor',
]);

function activateTranscriptPreview(): void {
  const tab = document.getElementById('pvtab-transcript');
  if (tab instanceof HTMLButtonElement) activatePvTab(tab, false);
}

/** Подцветка изменяемых частей: flash на всех элементах с data-flash */
function flashChanged(keys: string[]): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-flash]')) {
    const list = (el.dataset.flash ?? '').split(/\s+/);
    if (!keys.some((k) => list.includes(k))) continue;
    el.classList.remove('flash');
    void el.offsetWidth; // перезапуск анимации
    el.classList.add('flash');
  }
}

async function setAndSave(patch: Partial<ExtensionSettings>): Promise<void> {
  settings = await saveSettings(patch);
  syncForm();
  flashSaved();
  const keys = Object.keys(patch);
  flashChanged(keys);
  if (keys.some((k) => TRANSCRIPT_KEYS.has(k))) {
    activateTranscriptPreview();
  }
}

for (const r of modeRadios) {
  r.addEventListener('change', () => {
    if (r.checked) void setAndSave({ wordHighlight: r.value as WordHighlightMode });
  });
}

panelOpacityRange.addEventListener('input', () => {
  const pct = Number(panelOpacityRange.value);
  panelOpacityValue.textContent = `${pct}%`;
  document.documentElement.style.setProperty(
    '--pn-panel-bg',
    hexToRgba(settings.panelBgColor, pct / 100),
  );
  void setAndSave({ panelBgOpacity: pct / 100 });
});

subsOpacityRange.addEventListener('input', () => {
  const pct = Number(subsOpacityRange.value);
  subsOpacityValue.textContent = `${pct}%`;
  pvSubtitle.style.backgroundColor = `rgba(8, 8, 8, ${pct / 100})`;
  void setAndSave({ bgOpacity: pct / 100 });
});

resetSubsPos.addEventListener('click', () => {
  void setAndSave({ subtitlePosition: null });
});

resetAll.addEventListener('click', () =>
  void setAndSave({
    wordHighlight: DEFAULT_SETTINGS.wordHighlight,
    enHighlightColor: DEFAULT_SETTINGS.enHighlightColor,
    ruHighlightColor: DEFAULT_SETTINGS.ruHighlightColor,
    panelBgColor: DEFAULT_SETTINGS.panelBgColor,
    panelBgOpacity: DEFAULT_SETTINGS.panelBgOpacity,
    panelRuTextColor: DEFAULT_SETTINGS.panelRuTextColor,
    panelEnTextColor: DEFAULT_SETTINGS.panelEnTextColor,
    tsTextColor: DEFAULT_SETTINGS.tsTextColor,
    tsPillBgColor: DEFAULT_SETTINGS.tsPillBgColor,
    bgOpacity: DEFAULT_SETTINGS.bgOpacity,
    subtitlePosition: DEFAULT_SETTINGS.subtitlePosition,
  }),
);

// ---------- Preview tabs (демо-панель «Конспект / Транскрипт / Переводчик») ----------
const pvTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.pv-tab'));

function activatePvTab(target: HTMLButtonElement, focus = true): void {
  for (const tab of pvTabs) {
    const selected = tab === target;
    tab.classList.toggle('pv-tab-active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const view = document.getElementById(tab.getAttribute('aria-controls') ?? '');
    if (view) {
      view.classList.toggle('active', selected);
      view.hidden = !selected;
    }
  }
  if (focus) target.focus();
}

pvTabs.forEach((tab, i) => {
  tab.addEventListener('click', () => activatePvTab(tab, false));
  tab.addEventListener('keydown', (e) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % pvTabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + pvTabs.length) % pvTabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = pvTabs.length - 1;
    if (next === -1) return;
    e.preventDefault();
    activatePvTab(pvTabs[next], true);
  });
});

// ---------- Animation loop ----------
function startPreview(): void {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (reduceMotion) {
    applyPreviewHighlight(3, 2);
    return;
  }
  const start = performance.now();
  const tick = (now: number) => {
    const elapsed = (now - start) % (CUE_MS + HOLD_MS);
    if (elapsed < CUE_MS) {
      applyPreviewHighlight(
        currentWordIndex(enLine.timings, elapsed),
        currentWordIndex(ruLine.timings, elapsed),
      );
    } else {
      applyPreviewHighlight(-1, -1);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function main(): Promise<void> {
  settings = await loadSettings();
  syncForm();
  startPreview();
}

void main();
