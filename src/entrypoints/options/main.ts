import { loadSettings, saveSettings } from '../../lib/storage';
import type { HealthCheckResponse } from '../../types/messages';
import type { DisplayMode, ExtensionSettings, ProviderId } from '../../types/settings';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

async function initOptions(): Promise<void> {
  const provider = $<HTMLSelectElement>('provider');
  const displayMode = $<HTMLSelectElement>('display-mode');
  const enabled = $<HTMLInputElement>('enabled');
  const autoTranslate = $<HTMLInputElement>('auto-translate');
  const panels: Record<ProviderId, HTMLElement> = {
    google: $('panel-google'),
    lmstudio: $('panel-lmstudio'),
    openai: $('panel-openai'),
    gemini: $('panel-gemini'),
  };
  const lmsUrl = $<HTMLInputElement>('lms-url');
  const lmsModel = $<HTMLInputElement>('lms-model');
  const lmsModels = $<HTMLDataListElement>('lms-models');
  const oaiUrl = $<HTMLInputElement>('oai-url');
  const oaiKey = $<HTMLInputElement>('oai-key');
  const oaiModel = $<HTMLInputElement>('oai-model');
  const gemKey = $<HTMLInputElement>('gem-key');
  const gemModel = $<HTMLInputElement>('gem-model');
  const btnTest = $<HTMLButtonElement>('btn-test');
  const testResult = $<HTMLDivElement>('test-result');
  const btnClearCache = $<HTMLButtonElement>('btn-clear-cache');
  const cacheResult = $<HTMLDivElement>('cache-result');

  let settings: ExtensionSettings = await loadSettings();

  const paint = () => {
    provider.value = settings.provider;
    displayMode.value = settings.displayMode;
    enabled.checked = settings.enabled;
    autoTranslate.checked = settings.autoTranslate;
    (Object.keys(panels) as ProviderId[]).forEach((id) =>
      panels[id].classList.toggle('hidden', id !== settings.provider),
    );
    lmsUrl.value = settings.lmstudio.baseUrl;
    lmsModel.value = settings.lmstudio.model;
    oaiUrl.value = settings.openai.baseUrl;
    oaiKey.value = settings.openai.apiKey;
    oaiModel.value = settings.openai.model;
    gemKey.value = settings.gemini.apiKey;
    gemModel.value = settings.gemini.model;
  };
  paint();

  const readFields = (): Partial<ExtensionSettings> => ({
    provider: provider.value as ProviderId,
    displayMode: displayMode.value as DisplayMode,
    enabled: enabled.checked,
    autoTranslate: autoTranslate.checked,
    lmstudio: { baseUrl: lmsUrl.value, model: lmsModel.value },
    openai: { baseUrl: oaiUrl.value, apiKey: oaiKey.value, model: oaiModel.value },
    gemini: { apiKey: gemKey.value, model: gemModel.value },
  });

  const persist = async () => {
    settings = await saveSettings(readFields());
    paint();
  };

  [provider, displayMode].forEach((el) => el.addEventListener('change', () => void persist()));
  enabled.addEventListener('change', () => void persist());
  autoTranslate.addEventListener('change', () => void persist());
  [lmsUrl, lmsModel, oaiUrl, oaiKey, oaiModel, gemKey, gemModel].forEach((el) =>
    el.addEventListener('change', () => void persist()),
  );

  btnTest.addEventListener('click', async () => {
    await persist();
    testResult.classList.remove('hidden', 'ok', 'err');
    testResult.textContent = 'Проверяю…';
    const res = (await browser.runtime.sendMessage({ type: 'HEALTH_CHECK', settings })) as HealthCheckResponse;
    testResult.textContent = res.message;
    testResult.classList.add(res.ok ? 'ok' : 'err');
    if (res.models?.length) {
      lmsModels.innerHTML = '';
      for (const m of res.models) {
        const opt = document.createElement('option');
        opt.value = m;
        lmsModels.appendChild(opt);
      }
    }
  });

  btnClearCache.addEventListener('click', async () => {
    await browser.runtime.sendMessage({ type: 'CLEAR_TRANSLATION_CACHE' });
    cacheResult.classList.remove('hidden');
    cacheResult.textContent = 'Кэш переводов очищен.';
  });
}

void initOptions();
