import { loadSettings, saveSettings } from '../../lib/storage';
import { normalizeHexColor } from '../../lib/color';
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
const enColor = $<HTMLInputElement>('en-color');
const ruColor = $<HTMLInputElement>('ru-color');
const enHex = $<HTMLInputElement>('en-hex');
const ruHex = $<HTMLInputElement>('ru-hex');
const enFill = $<HTMLSpanElement>('en-fill');
const ruFill = $<HTMLSpanElement>('ru-fill');
const enReset = $<HTMLButtonElement>('en-reset');
const ruReset = $<HTMLButtonElement>('ru-reset');
const resetAll = $<HTMLButtonElement>('reset-all');
const previewCard = $<HTMLDivElement>('preview-card');
const savedFlash = $<HTMLParagraphElement>('saved-flash');
const previewNote = $<HTMLParagraphElement>('preview-note');
const pvEn = $<HTMLDivElement>('pv-en');
const pvRu = $<HTMLDivElement>('pv-ru');

let settings: ExtensionSettings;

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

function applyPreviewChrome(): void {
  previewCard.style.setProperty('--wh-en', settings.enHighlightColor);
  previewCard.style.setProperty('--wh-ru', settings.ruHighlightColor);
  enFill.style.background = settings.enHighlightColor;
  ruFill.style.background = settings.ruHighlightColor;
}

// ---------- Form sync ----------
function syncForm(): void {
  for (const r of modeRadios) r.checked = r.value === settings.wordHighlight;
  enColor.value = settings.enHighlightColor;
  ruColor.value = settings.ruHighlightColor;
  enHex.value = settings.enHighlightColor;
  ruHex.value = settings.ruHighlightColor;
  enHex.classList.remove('invalid');
  ruHex.classList.remove('invalid');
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

function bindColorPair(
  colorInput: HTMLInputElement,
  hexInput: HTMLInputElement,
  line: 'en' | 'ru',
): void {
  const key = line === 'en' ? 'enHighlightColor' : 'ruHighlightColor';
  colorInput.addEventListener('input', () => {
    void setAndSave({ [key]: colorInput.value });
  });
  hexInput.addEventListener('change', () => {
    const probe = normalizeHexColor(hexInput.value, '__invalid__');
    if (probe === '__invalid__') {
      hexInput.classList.add('invalid');
      window.setTimeout(() => {
        hexInput.classList.remove('invalid');
        hexInput.value = settings[key];
      }, 900);
      return;
    }
    hexInput.classList.remove('invalid');
    if (probe !== settings[key]) {
      void setAndSave({ [key]: probe });
    } else {
      syncForm();
    }
  });
}

bindColorPair(enColor, enHex, 'en');
bindColorPair(ruColor, ruHex, 'ru');

enReset.addEventListener('click', () =>
  void setAndSave({ enHighlightColor: DEFAULT_SETTINGS.enHighlightColor }),
);
ruReset.addEventListener('click', () =>
  void setAndSave({ ruHighlightColor: DEFAULT_SETTINGS.ruHighlightColor }),
);
resetAll.addEventListener('click', () =>
  void setAndSave({
    wordHighlight: DEFAULT_SETTINGS.wordHighlight,
    enHighlightColor: DEFAULT_SETTINGS.enHighlightColor,
    ruHighlightColor: DEFAULT_SETTINGS.ruHighlightColor,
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
