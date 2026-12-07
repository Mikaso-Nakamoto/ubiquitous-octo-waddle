import { normalizeHexColor } from './color';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type ExtensionSettings,
  type OpenRouterModelEntry,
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

function isOpenRouterModelEntry(raw: unknown): raw is OpenRouterModelEntry {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Partial<OpenRouterModelEntry>;
  return (
    typeof m.id === 'string' &&
    m.id.trim().length > 0 &&
    m.id.length <= 200 &&
    typeof m.name === 'string' &&
    m.name.length <= 200 &&
    typeof m.contextLength === 'number' &&
    Number.isFinite(m.contextLength) &&
    m.contextLength >= 0
  );
}

function mergeSettings(raw: unknown): ExtensionSettings {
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
    openrouter: {
      apiKey:
        typeof obj.openrouter?.apiKey === 'string'
          ? obj.openrouter.apiKey
          : DEFAULT_SETTINGS.openrouter.apiKey,
      model:
        typeof obj.openrouter?.model === 'string'
          ? obj.openrouter.model.trim()
          : DEFAULT_SETTINGS.openrouter.model,
      models: Array.isArray(obj.openrouter?.models)
        ? obj.openrouter.models.filter(isOpenRouterModelEntry)
        : structuredClone(DEFAULT_SETTINGS.openrouter.models),
      modelsFetchedAt:
        typeof obj.openrouter?.modelsFetchedAt === 'number' &&
        Number.isFinite(obj.openrouter.modelsFetchedAt) &&
        obj.openrouter.modelsFetchedAt >= 0
          ? obj.openrouter.modelsFetchedAt
          : DEFAULT_SETTINGS.openrouter.modelsFetchedAt,
    },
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
      model: obj.gemini?.model?.trim() || DEFAULT_SETTINGS.gemini.model,
    },
  };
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
    openrouter: { ...current.openrouter, ...(patch.openrouter ?? {}) },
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
