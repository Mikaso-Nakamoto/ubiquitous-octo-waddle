import { normalizeHexColor } from './color';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type ExtensionSettings,
  type SubtitleLang,
  type SubtitlePosition,
  type WordHighlightMode,
} from '../types/settings';

function parseSubtitleLang(raw: unknown): SubtitleLang {
  return raw === 'ru' || raw === 'en' || raw === 'both'
    ? raw
    : DEFAULT_SETTINGS.subtitleLang;
}

function parseWordHighlight(raw: unknown): WordHighlightMode {
  return raw === 'both' || raw === 'en' || raw === 'ru' || raw === 'off'
    ? raw
    : DEFAULT_SETTINGS.wordHighlight;
}

function parseSubtitlePosition(raw: unknown): SubtitlePosition | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<SubtitlePosition>;
  if (
    typeof obj.x !== 'number' ||
    typeof obj.y !== 'number' ||
    !Number.isFinite(obj.x) ||
    !Number.isFinite(obj.y)
  ) {
    return null;
  }
  // Clamp into a sane zone so subtitles can never be lost off-screen
  return {
    x: Math.min(0.94, Math.max(0.06, obj.x)),
    y: Math.min(0.95, Math.max(0.05, obj.y)),
  };
}

function parseTargetLang(v: unknown): 'ru' | 'uk' | 'be' {
  return v === 'uk' || v === 'be' ? v : 'ru';
}

export function mergeSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const obj = raw as Partial<ExtensionSettings>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_SETTINGS.enabled,
    bgOpacity:
      typeof obj.bgOpacity === 'number' && Number.isFinite(obj.bgOpacity)
        ? Math.min(1, Math.max(0, obj.bgOpacity))
        : DEFAULT_SETTINGS.bgOpacity,
    subtitleLang: parseSubtitleLang(obj.subtitleLang),
    translationTarget: parseTargetLang(obj.translationTarget),
    subtitlePosition: parseSubtitlePosition(obj.subtitlePosition),
    wordHighlight: parseWordHighlight(obj.wordHighlight),
    enHighlightColor: normalizeHexColor(obj.enHighlightColor, DEFAULT_SETTINGS.enHighlightColor),
    ruHighlightColor: normalizeHexColor(obj.ruHighlightColor, DEFAULT_SETTINGS.ruHighlightColor),
    panelBgColor: normalizeHexColor(obj.panelBgColor, DEFAULT_SETTINGS.panelBgColor),
    panelBgOpacity:
      typeof obj.panelBgOpacity === 'number' && Number.isFinite(obj.panelBgOpacity)
        ? Math.min(1, Math.max(0, obj.panelBgOpacity))
        : DEFAULT_SETTINGS.panelBgOpacity,
    panelRuTextColor: normalizeHexColor(obj.panelRuTextColor, DEFAULT_SETTINGS.panelRuTextColor),
    panelEnTextColor: normalizeHexColor(obj.panelEnTextColor, DEFAULT_SETTINGS.panelEnTextColor),
    tsTextColor: normalizeHexColor(obj.tsTextColor, DEFAULT_SETTINGS.tsTextColor),
    tsPillBgColor: normalizeHexColor(obj.tsPillBgColor, DEFAULT_SETTINGS.tsPillBgColor),
    provider:
      obj.provider === 'google' ||
      obj.provider === 'lmstudio' ||
      obj.provider === 'openai' ||
      obj.provider === 'gemini'
        ? obj.provider
        : DEFAULT_SETTINGS.provider,
    lmstudio: {
      baseUrl: obj.lmstudio?.baseUrl?.trim() || DEFAULT_SETTINGS.lmstudio.baseUrl,
      model: obj.lmstudio?.model?.trim() || DEFAULT_SETTINGS.lmstudio.model,
    },
    openai: {
      baseUrl: obj.openai?.baseUrl?.trim() || DEFAULT_SETTINGS.openai.baseUrl,
      apiKey: obj.openai?.apiKey ?? DEFAULT_SETTINGS.openai.apiKey,
      model: obj.openai?.model?.trim() || DEFAULT_SETTINGS.openai.model,
    },
    gemini: {
      apiKey: obj.gemini?.apiKey ?? DEFAULT_SETTINGS.gemini.apiKey,
      // Google retired the 2.5 line for new users (404 "no longer available") —
      // upgrade stale stored ids instead of failing at request time.
      model: migrateGeminiModel(obj.gemini?.model?.trim()) || DEFAULT_SETTINGS.gemini.model,
    },
  };
}

/** Models Google shut for new API keys; map to the recommended replacement. */
const RETIRED_GEMINI_MODELS: Record<string, string> = {
  'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite-preview-09-2025': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite-001': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-preview-09-2025': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-preview-09-25': 'gemini-3.5-flash-lite',
  'gemini-2.5-pro': 'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview': 'gemini-3.5-flash-lite',
};

function migrateGeminiModel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  return RETIRED_GEMINI_MODELS[model] ?? model;
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const result = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
  return mergeSettings(result[SETTINGS_STORAGE_KEY]);
}

export async function saveSettings(
  patch: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next: ExtensionSettings = mergeSettings({
    ...current,
    ...patch,
    lmstudio: { ...current.lmstudio, ...(patch.lmstudio ?? {}) },
    openai: { ...current.openai, ...(patch.openai ?? {}) },
    gemini: { ...current.gemini, ...(patch.gemini ?? {}) },
  });
  await browser.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

export function subscribeSettings(
  callback: (settings: ExtensionSettings) => void,
): () => void {
  const listener = (
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ) => {
    if (areaName !== 'local') return;
    if (SETTINGS_STORAGE_KEY in changes) {
      callback(mergeSettings(changes[SETTINGS_STORAGE_KEY].newValue));
    }
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export function getModelKeyForSettings(settings: ExtensionSettings): string {
  switch (settings.provider) {
    case 'google':
      return 'google-free';
    case 'lmstudio':
      return `lmstudio:${settings.lmstudio.model || 'auto'}`;
    case 'openai':
      return `openai:${settings.openai.model || 'default'}`;
    case 'gemini':
      return `gemini:${settings.gemini.model || 'default'}`;
  }
}
