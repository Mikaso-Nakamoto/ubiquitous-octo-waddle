import { loadSettings, saveSettings } from '../../lib/storage';
import { hexToRgba, parseCssColor } from '../../lib/color';
import { computeWordTimings, currentWordIndex } from '../../lib/word-timing';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type WordHighlightMode,
} from '../../types/settings';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} not found`);
  return el as T;
}

const EN_TEXT = "Recognize that AI isn't just a tool.";
const RU_TEXT = 'ИИ — это не просто инструмент.';
const CUE_MS = 4600;
const HOLD_MS = 800;

const modeRadios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="wh-mode"]'),
);
const previewCard = $<HTMLDivElement>('preview-card');
const savedFlash = $<HTMLParagraphElement>('saved-flash');
const previewNote = $<HTMLParagraphElement>('preview-note');
const pvEn = $<HTMLDivElement>('pv-en');
const pvRu = $<HTMLDivElement>('pv-ru');
const pvSubtitle = $<HTMLDivElement>('pv-subtitle');
const hlColors = $<HTMLDivElement>('hl-colors');
const panelColors = $<HTMLDivElement>('panel-colors');
const panelOpacityRange = $<HTMLInputElement>('panel-opacity-range');
const panelOpacityValue = $<HTMLSpanElement>('panel-opacity-value');
const subsOpacityRange = $<HTMLInputElement>('subs-opacity-range');
const subsOpacityValue = $<HTMLSpanElement>('subs-opacity-value');
const resetAll = $<HTMLButtonElement>('reset-all');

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
  row.className = 'color-row';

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
  hex.placeholder = '#ffd54f · tomato · rgb(255 213 79)';
  hex.title =
    'Любой CSS-цвет: #fff, #ffd54f, RRGGBB, rgb(255 213 79), rgba(…), hsl(45 89% 63%), tomato, lightsteelblue…';
  hex.setAttribute('aria-label', `Цвет — ${def.label}`);
  // Click = select all, so Ctrl+V replaces the value instantly
  hex.addEventListener('focus', () => hex.select());
  hex.addEventListener('click', () => hex.select());
  meta.append(name, hex);

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'ghost-btn';
  reset.textContent = 'Сброс';
  reset.title = `Вернуть ${DEFAULT_SETTINGS[def.key]}`;

  row.append(swatch, meta, reset);
  def.container.appendChild(row);

  color.addEventListener('input', () => {
    void setAndSave({ [def.key]: color.value });
  });
  hex.addEventListener('change', () => {
    const probe = parseCssColor(hex.value);
    if (!probe) {
      // Not a color: flash red, then restore the current value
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
      void setAndSave({ [def.key]: probe });
    } else {
      syncForm();
    }
  });
  reset.addEventListener('click', () => {
    void setAndSave({ [def.key]: DEFAULT_SETTINGS[def.key] });
  });

  colorRows.push({ key: def.key, color, hex, fill });
}

buildColorRow({ key: 'enHighlightColor', label: 'Английская строка — подсветка', container: hlColors });
buildColorRow({ key: 'ruHighlightColor', label: 'Русская строка — подсветка', container: hlColors });

buildColorRow({ key: 'panelBgColor', label: 'Фон окна', container: panelColors });
buildColorRow({ key: 'panelRuTextColor', label: 'Текст — русский', container: panelColors });
buildColorRow({ key: 'panelEnTextColor', label: 'Текст — английский', container: panelColors });
buildColorRow({ key: 'tsTextColor', label: 'Тайм-код — цифры', container: panelColors });
buildColorRow({ key: 'tsPillBgColor', label: 'Тайм-код — фон', container: panelColors });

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

/** Push every color/opacity into the preview surfaces */
function applyPreviewChrome(): void {
  previewCard.style.setProperty('--wh-en', settings.enHighlightColor);
  previewCard.style.setProperty('--wh-ru', settings.ruHighlightColor);
  previewCard.style.setProperty('--pn-panel-bg', hexToRgba(settings.panelBgColor, settings.panelBgOpacity));
  previewCard.style.setProperty('--pn-ru', settings.panelRuTextColor);
  previewCard.style.setProperty('--pn-en', settings.panelEnTextColor);
  previewCard.style.setProperty('--pn-ts-text', settings.tsTextColor);
  previewCard.style.setProperty('--pn-ts-bg', hexToRgba(settings.tsPillBgColor, 0.2));
  pvSubtitle.style.backgroundColor = `rgba(8, 8, 8, ${settings.bgOpacity})`;
}

// ---------- Form sync ----------
function syncForm(): void {
  for (const r of modeRadios) r.checked = r.value === settings.wordHighlight;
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
  applyPreviewChrome();
}

let flashTimer: number | undefined;
function flashSaved(): void {
  savedFlash.classList.add('show');
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => savedFlash.classList.remove('show'), 1400);
}

async function setAndSave(patch: Partial<ExtensionSettings>): Promise<void> {
  settings = await saveSettings(patch);
  syncForm();
  flashSaved();
}

for (const r of modeRadios) {
  r.addEventListener('change', () => {
    if (r.checked) void setAndSave({ wordHighlight: r.value as WordHighlightMode });
  });
}

panelOpacityRange.addEventListener('input', () => {
  const pct = Number(panelOpacityRange.value);
  panelOpacityValue.textContent = `${pct}%`;
  previewCard.style.setProperty('--pn-panel-bg', hexToRgba(settings.panelBgColor, pct / 100));
  void setAndSave({ panelBgOpacity: pct / 100 });
});

subsOpacityRange.addEventListener('input', () => {
  const pct = Number(subsOpacityRange.value);
  subsOpacityValue.textContent = `${pct}%`;
  pvSubtitle.style.backgroundColor = `rgba(8, 8, 8, ${pct / 100})`;
  void setAndSave({ bgOpacity: pct / 100 });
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
  }),
);

// ---------- Animation loop ----------
function startPreview(): void {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (reduceMotion) {
    previewNote.textContent =
      'Анимация отключена системой (prefers-reduced-motion) — показан средний момент реплики.';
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
