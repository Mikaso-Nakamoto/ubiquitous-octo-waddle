import { loadSettings, saveSettings } from '../../lib/storage';
import type {
  HealthCheckResponse,
  RuntimeRequest,
  TabVideoStatus,
} from '../../types/messages';
import type { ExtensionSettings, ProviderId } from '../../types/settings';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const CORE_ORIGINS = [
  'https://www.youtube.com/*',
  'https://translate.googleapis.com/*',
  'http://127.0.0.1/*',
  'http://localhost/*',
];

function originPatternFromUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

async function sendBg<T>(req: RuntimeRequest): Promise<T> {
  return (await browser.runtime.sendMessage(req)) as T;
}

async function initPopup(): Promise<void> {
  const toggleEnabled = $<HTMLInputElement>('toggle-enabled');
  const opacityRange = $<HTMLInputElement>('opacity-range');
  const opacityValue = $<HTMLSpanElement>('opacity-value');
  const opacityPreview = $<HTMLSpanElement>('opacity-preview');
  const providerSelect = $<HTMLSelectElement>('provider-select');

  const panelLmStudio = $<HTMLDivElement>('panel-lmstudio');
  const panelOpenAi = $<HTMLDivElement>('panel-openai');
  const panelGemini = $<HTMLDivElement>('panel-gemini');

  const lmsUrl = $<HTMLInputElement>('lms-url');
  const lmsModel = $<HTMLInputElement>('lms-model');
  const lmsModelsList = $<HTMLDataListElement>('lms-models-list');

  const oaiUrl = $<HTMLInputElement>('oai-url');
  const oaiKey = $<HTMLInputElement>('oai-key');
  const oaiModel = $<HTMLInputElement>('oai-model');

  const gemKey = $<HTMLInputElement>('gem-key');
  const gemModel = $<HTMLInputElement>('gem-model');

  const btnTest = $<HTMLButtonElement>('btn-test');
  const testResult = $<HTMLDivElement>('test-result');
  const tabStatusEl = $<HTMLDivElement>('tab-status');
  const btnClearCache = $<HTMLButtonElement>('btn-clear-cache');

  const permBanner = $<HTMLElement>('perm-banner');
  const btnGrantPerms = $<HTMLButtonElement>('btn-grant-perms');

  let settings: ExtensionSettings = await loadSettings();

  const updateOpacityPreview = (pct: number) => {
    opacityValue.textContent = `${pct}%`;
    opacityPreview.style.backgroundColor = `rgba(10, 10, 14, ${(pct / 100).toFixed(2)})`;
  };

  const syncPanels = (provider: ProviderId) => {
    panelLmStudio.classList.toggle('hidden', provider !== 'lmstudio');
    panelOpenAi.classList.toggle('hidden', provider !== 'openai');
    panelGemini.classList.toggle('hidden', provider !== 'gemini');
    testResult.classList.add('hidden');
  };

  const populateForm = (s: ExtensionSettings) => {
    toggleEnabled.checked = s.enabled;
    const pct = Math.round(s.bgOpacity * 100);
    opacityRange.value = String(pct);
    updateOpacityPreview(pct);

    providerSelect.value = s.provider;
    lmsUrl.value = s.lmstudio.baseUrl;
    lmsModel.value = s.lmstudio.model;
    oaiUrl.value = s.openai.baseUrl;
    oaiKey.value = s.openai.apiKey;
    oaiModel.value = s.openai.model;
    gemKey.value = s.gemini.apiKey;
    gemModel.value = s.gemini.model;

    syncPanels(s.provider);
  };

  populateForm(settings);

  // Check Firefox MV3 host permissions (users can revoke or defer them in Firefox/Zen)
  const checkCorePermissions = async () => {
    try {
      const has = await browser.permissions.contains({ origins: CORE_ORIGINS });
      permBanner.classList.toggle('hidden', has);
    } catch {
      permBanner.classList.add('hidden');
    }
  };
  await checkCorePermissions();

  btnGrantPerms.addEventListener('click', async () => {
    try {
      await browser.permissions.request({ origins: CORE_ORIGINS });
    } catch {
      // Ignore user cancel
    }
    await checkCorePermissions();
  });

  // Main On/Off toggle
  toggleEnabled.addEventListener('change', async () => {
    settings = await saveSettings({ enabled: toggleEnabled.checked });
    void refreshTabStatus();
  });

  // Opacity slider — instant live update
  opacityRange.addEventListener('input', () => {
    const pct = Number(opacityRange.value);
    updateOpacityPreview(pct);
    void saveSettings({ bgOpacity: pct / 100 }).then((s) => {
      settings = s;
    });
  });

  // Provider selection
  providerSelect.addEventListener('change', async () => {
    const provider = providerSelect.value as ProviderId;
    syncPanels(provider);
    settings = await saveSettings({ provider });
    void refreshTabStatus();
  });

  // Debounced saver for text inputs
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleFieldsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      settings = await saveSettings({
        lmstudio: {
          baseUrl: lmsUrl.value.trim() || 'http://127.0.0.1:1234/v1',
          model: lmsModel.value.trim() || 'auto',
        },
        openai: {
          baseUrl: oaiUrl.value.trim() || 'https://api.openai.com/v1',
          apiKey: oaiKey.value.trim(),
          model: oaiModel.value.trim() || 'gpt-4o-mini',
        },
        gemini: {
          apiKey: gemKey.value.trim(),
          model: gemModel.value.trim() || 'gemini-2.5-flash-lite',
        },
      });
    }, 300);
  };

  for (const el of [lmsUrl, lmsModel, oaiUrl, oaiKey, oaiModel, gemKey, gemModel]) {
    el.addEventListener('input', scheduleFieldsSave);
  }

  // Request optional host permission when user configures an external API domain
  const ensureProviderHostPermission = async (s: ExtensionSettings): Promise<boolean> => {
    let origin: string | null = null;
    if (s.provider === 'lmstudio') {
      origin = originPatternFromUrl(s.lmstudio.baseUrl);
    } else if (s.provider === 'openai') {
      origin = originPatternFromUrl(s.openai.baseUrl);
    } else if (s.provider === 'gemini') {
      origin = 'https://generativelanguage.googleapis.com/*';
    }
    if (!origin) return true;

    try {
      const has = await browser.permissions.contains({ origins: [origin] });
      if (has) return true;
      return await browser.permissions.request({ origins: [origin] });
    } catch {
      return true;
    }
  };

  // Health check + LM Studio model auto-discovery
  btnTest.addEventListener('click', async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }

    settings = await saveSettings({
      provider: providerSelect.value as ProviderId,
      lmstudio: {
        baseUrl: lmsUrl.value.trim() || 'http://127.0.0.1:1234/v1',
        model: lmsModel.value.trim() || 'auto',
      },
      openai: {
        baseUrl: oaiUrl.value.trim() || 'https://api.openai.com/v1',
        apiKey: oaiKey.value.trim(),
        model: oaiModel.value.trim() || 'gpt-4o-mini',
      },
      gemini: {
        apiKey: gemKey.value.trim(),
        model: gemModel.value.trim() || 'gemini-2.5-flash-lite',
      },
    });

    const permitted = await ensureProviderHostPermission(settings);
    if (!permitted) {
      testResult.textContent = 'Нет разрешения на доступ к домену выбранного API.';
      testResult.className = 'test-result err';
      return;
    }

    btnTest.disabled = true;
    btnTest.textContent = 'Проверка...';
    testResult.classList.add('hidden');

    try {
      const res = await sendBg<HealthCheckResponse>({
        type: 'HEALTH_CHECK',
        settings,
      });

      testResult.textContent = res.message;
      testResult.className = `test-result ${res.ok ? 'ok' : 'err'}`;

      if (settings.provider === 'lmstudio' && Array.isArray(res.models)) {
        lmsModelsList.innerHTML = '';
        const autoOpt = document.createElement('option');
        autoOpt.value = 'auto';
        lmsModelsList.appendChild(autoOpt);
        for (const m of res.models) {
          const opt = document.createElement('option');
          opt.value = m;
          lmsModelsList.appendChild(opt);
        }
      }
    } catch (err) {
      testResult.textContent =
        err instanceof Error ? err.message : 'Ошибка при проверке соединения';
      testResult.className = 'test-result err';
    } finally {
      btnTest.disabled = false;
      btnTest.textContent = 'Проверить соединение';
    }
  });

  // Clear IndexedDB translation cache
  btnClearCache.addEventListener('click', async () => {
    btnClearCache.textContent = 'Очистка...';
    await sendBg({ type: 'CLEAR_CACHE' });
    btnClearCache.textContent = 'Кэш очищен';
    setTimeout(() => {
      btnClearCache.textContent = 'Очистить кэш';
    }, 1600);
  });

  // Live tab video status
  const refreshTabStatus = async () => {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab?.id || !activeTab.url?.includes('youtube.com/watch')) {
        tabStatusEl.innerHTML = 'Откройте обычное видео YouTube (<code>/watch</code>)';
        return;
      }

      const status = await sendBg<TabVideoStatus | null>({
        type: 'GET_TAB_STATUS',
        tabId: activeTab.id,
      });

      if (!status || !status.videoId) {
        tabStatusEl.textContent = 'Обновите вкладку YouTube для запуска';
        return;
      }

      const rateBadge =
        status.playbackRate && Math.abs(status.playbackRate - 1) > 0.05
          ? ` · ${status.playbackRate.toFixed(1).replace(/\.0$/, '')}x`
          : '';
      const progress =
        status.totalChunks > 0
          ? ` (${status.translatedChunks}/${status.totalChunks})`
          : '';
      const modelInfo = status.resolvedModel ? ` · ${status.resolvedModel}` : '';

      tabStatusEl.textContent = `${status.message}${progress}${rateBadge}${modelInfo}`;
      tabStatusEl.title = tabStatusEl.textContent;
    } catch {
      tabStatusEl.textContent = 'Статус вкладки недоступен';
    }
  };

  await refreshTabStatus();
}

void initPopup();
