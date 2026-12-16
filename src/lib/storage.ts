import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  type ExtensionSettings,
} from '../types/settings';

function parseDisplayMode(raw: unknown): ExtensionSettings['displayMode'] {
  return raw === 'bilingual' ? 'bilingual' : 'replace';
}

function parseProvider(raw: unknown): ExtensionSettings['provider'] {
  return raw === 'lmstudio' || raw === 'openai' || raw === 'gemini' || raw === 'google'
    ? raw
    : DEFAULT_SETTINGS.provider;
}

/** Models Google shut for new API keys; map to the recommended replacement. */
const RETIRED_GEMINI_MODELS: Record<string, string> = {
  'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite-preview-09-2025': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite-001': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash-preview-09-2025': 'gemini-3.5-flash-lite',
  'gemini-2.5-preview-09-25': 'gemini-3.5-flash-lite',
  'gemini-2.5-pro': 'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview': 'gemini-3.5-flash-lite',
};

function migrateGeminiModel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  return RETIRED_GEMINI_MODELS[model] ?? model;
}

export function mergeSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const obj = raw as Partial<ExtensionSettings>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_SETTINGS.enabled,
    autoTranslate: typeof obj.autoTranslate === 'boolean' ? obj.autoTranslate : DEFAULT_SETTINGS.autoTranslate,
    displayMode: parseDisplayMode(obj.displayMode),
    provider: parseProvider(obj.provider),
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
      model: migrateGeminiModel(obj.gemini?.model?.trim()) || DEFAULT_SETTINGS.gemini.model,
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

export function formatProviderLabel(settings: ExtensionSettings, resolvedModel?: string): string {
  switch (settings.provider) {
    case 'google':
      return 'Google Translate';
    case 'lmstudio': {
      const m = resolvedModel || settings.lmstudio.model || 'auto';
      return m === 'auto' ? 'LM Studio (auto)' : `LM Studio · ${m}`;
    }
    case 'openai':
      return settings.openai.model || 'OpenAI API';
    case 'gemini':
      return settings.gemini.model || 'Gemini API';
  }
}
