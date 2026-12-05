import { loadSettings, saveSettings } from '../../lib/storage';
import { formatSummaryMarkdown, formatTimestamp } from '../../lib/summary';
import type { VideoSummary } from '../../types/captions';
import type {
  GenerateSummaryResponse,
  HealthCheckResponse,
  RuntimeRequest,
  TabTranscriptPayload,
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

async function getActiveYouTubeTab(): Promise<{ id: number; url: string } | null> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  if (!active?.id || !active.url?.includes('youtube.com/watch')) return null;
  return { id: active.id, url: active.url };
}

async function initPopup(): Promise<void> {
  const toggleEnabled = $<HTMLInputElement>('toggle-enabled');
  const opacityRange = $<HTMLInputElement>('opacity-range');
  const opacityValue = $<HTMLSpanElement>('opacity-value');
  const opacityPreview = $<HTMLSpanElement>('opacity-preview');
  const providerSelect = $<HTMLSelectElement>('provider-select');

  const tabBtnSubs = $<HTMLButtonElement>('tab-btn-subs');
  const tabBtnSummary = $<HTMLButtonElement>('tab-btn-summary');
  const tabSubs = $<HTMLDivElement>('tab-subs');
  const tabSummary = $<HTMLDivElement>('tab-summary');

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

  // Summary elements
  const sumVideoTitle = $<HTMLDivElement>('sum-video-title');
  const sumVideoMeta = $<HTMLDivElement>('sum-video-meta');
  const btnSummarize = $<HTMLButtonElement>('btn-summarize');
  const btnCopyMd = $<HTMLButtonElement>('btn-copy-md');
  const sumError = $<HTMLDivElement>('sum-error');
  const sumLoading = $<HTMLElement>('sum-loading');
  const sumResult = $<HTMLDivElement>('sum-result');
  const sumTldr = $<HTMLParagraphElement>('sum-tldr');
  const sumModelBadge = $<HTMLSpanElement>('sum-model-badge');
  const sumChapters = $<HTMLDivElement>('sum-chapters');

  let settings: ExtensionSettings = await loadSettings();
  let currentTabStatus: TabVideoStatus | null = null;
  let currentTabUrl = '';
  let activeSummary: VideoSummary | null = null;

  // --- Tabs switching ---
  const setActiveTab = (tab: 'subs' | 'summary') => {
    const isSubs = tab === 'subs';
    tabBtnSubs.classList.toggle('active', isSubs);
    tabBtnSubs.setAttribute('aria-selected', String(isSubs));
    tabBtnSummary.classList.toggle('active', !isSubs);
    tabBtnSummary.setAttribute('aria-selected', String(!isSubs));
    tabSubs.classList.toggle('hidden', !isSubs);
    tabSummary.classList.toggle('hidden', isSubs);
    if (!isSubs) {
      void loadSummaryTabState();
    }
  };

  tabBtnSubs.addEventListener('click', () => setActiveTab('subs'));
  tabBtnSummary.addEventListener('click', () => setActiveTab('summary'));

  // --- Settings form ---
  const updateOpacityPreview = (pct: number) => {
    opacityValue.textContent = `${pct}%`;
    opacityPreview.style.backgroundColor = `rgba(12, 12, 16, ${(pct / 100).toFixed(2)})`;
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

  // Check Firefox MV3 host permissions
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
      // Ignore cancel
    }
    await checkCorePermissions();
  });

  toggleEnabled.addEventListener('change', async () => {
    settings = await saveSettings({ enabled: toggleEnabled.checked });
    void refreshTabStatus();
  });

  opacityRange.addEventListener('input', () => {
    const pct = Number(opacityRange.value);
    updateOpacityPreview(pct);
    void saveSettings({ bgOpacity: pct / 100 }).then((s) => {
      settings = s;
    });
  });

  providerSelect.addEventListener('change', async () => {
    const provider = providerSelect.value as ProviderId;
    syncPanels(provider);
    settings = await saveSettings({ provider });
    void refreshTabStatus();
  });

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const collectFieldsPatch = (): Partial<ExtensionSettings> => ({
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

  const scheduleFieldsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      settings = await saveSettings(collectFieldsPatch());
    }, 300);
  };

  for (const el of [lmsUrl, lmsModel, oaiUrl, oaiKey, oaiModel, gemKey, gemModel]) {
    el.addEventListener('input', scheduleFieldsSave);
  }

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

  btnTest.addEventListener('click', async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }

    settings = await saveSettings(collectFieldsPatch());

    const permitted = await ensureProviderHostPermission(settings);
    if (!permitted) {
      testResult.textContent = 'Нет разрешения на доступ к домену выбранного API.';
      testResult.className = 'notice err';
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
      testResult.className = `notice ${res.ok ? 'ok' : 'err'}`;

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
      testResult.className = 'notice err';
    } finally {
      btnTest.disabled = false;
      btnTest.textContent = 'Проверить соединение';
    }
  });

  btnClearCache.addEventListener('click', async () => {
    btnClearCache.textContent = 'Сброс...';
    await sendBg({ type: 'CLEAR_CACHE' });
    activeSummary = null;
    sumResult.classList.add('hidden');
    btnCopyMd.classList.add('hidden');
    btnSummarize.textContent = 'Сделать конспект';
    btnClearCache.textContent = 'Очищено';
    setTimeout(() => {
      btnClearCache.textContent = 'Сброс кэша';
    }, 1500);
  });

  // --- Summary rendering & actions ---
  const renderSummary = (summary: VideoSummary) => {
    activeSummary = summary;
    sumError.classList.add('hidden');
    sumLoading.classList.add('hidden');
    sumResult.classList.remove('hidden');
    btnCopyMd.classList.remove('hidden');
    btnSummarize.textContent = 'Обновить конспект';

    sumTldr.textContent = summary.tldr || 'Краткое содержание сформировано по главам ниже.';
    sumModelBadge.textContent = summary.model || summary.provider;
    sumChapters.innerHTML = '';

    for (const ch of summary.chapters) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'chapter-item';
      row.title = `Перейти к ${formatTimestamp(ch.timeSec)}`;

      const pill = document.createElement('span');
      pill.className = 'ts-pill';
      pill.textContent = formatTimestamp(ch.timeSec);

      const body = document.createElement('span');
      body.className = 'chapter-body';

      const title = document.createElement('span');
      title.className = 'chapter-title';
      title.textContent = ch.title;

      body.appendChild(title);
      if (ch.bullet) {
        const bullet = document.createElement('span');
        bullet.className = 'chapter-bullet';
        bullet.textContent = ch.bullet;
        body.appendChild(bullet);
      }

      row.appendChild(pill);
      row.appendChild(body);

      row.addEventListener('click', async () => {
        const tab = await getActiveYouTubeTab();
        if (!tab) return;
        await sendBg({
          type: 'SEEK_TAB_VIDEO',
          tabId: tab.id,
          timeSec: ch.timeSec,
        });
      });

      sumChapters.appendChild(row);
    }
  };

  const loadSummaryTabState = async () => {
    const tab = await getActiveYouTubeTab();
    if (!tab) {
      sumVideoTitle.textContent = 'Откройте ролик YouTube';
      sumVideoMeta.textContent = 'Конспект доступен на страницах youtube.com/watch';
      btnSummarize.disabled = true;
      sumResult.classList.add('hidden');
      btnCopyMd.classList.add('hidden');
      return;
    }

    currentTabUrl = tab.url;
    btnSummarize.disabled = false;

    if (currentTabStatus?.videoId) {
      sumVideoTitle.textContent = currentTabStatus.videoTitle || 'Текущее видео YouTube';
      const metaParts: string[] = [];
      if (currentTabStatus.channelName) metaParts.push(currentTabStatus.channelName);
      if (currentTabStatus.durationSec > 0) {
        metaParts.push(formatTimestamp(currentTabStatus.durationSec));
      }
      sumVideoMeta.textContent =
        metaParts.join(' · ') || 'Готово к созданию конспекта';

      // Check cached summary instantly
      const cached = await sendBg<VideoSummary | null>({
        type: 'GET_CACHED_SUMMARY',
        videoId: currentTabStatus.videoId,
        settings,
      });
      if (cached) {
        renderSummary(cached);
      } else {
        activeSummary = null;
        sumResult.classList.add('hidden');
        btnCopyMd.classList.add('hidden');
        btnSummarize.textContent = 'Сделать конспект';
      }
    }
  };

  const runSummary = async (forceRefresh: boolean) => {
    const tab = await getActiveYouTubeTab();
    if (!tab) return;

    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    settings = await saveSettings(collectFieldsPatch());

    sumError.classList.add('hidden');
    sumResult.classList.add('hidden');
    sumLoading.classList.remove('hidden');
    btnSummarize.disabled = true;
    btnSummarize.textContent = 'Анализирую...';

    try {
      const transcript = await sendBg<TabTranscriptPayload | null>({
        type: 'GET_TAB_TRANSCRIPT',
        tabId: tab.id,
      });

      if (!transcript || transcript.cues.length === 0) {
        throw new Error(
          'У этого видео не найдены английские субтитры для построения конспекта.',
        );
      }

      currentTabUrl = transcript.videoUrl || tab.url;
      sumVideoTitle.textContent = transcript.videoTitle || sumVideoTitle.textContent;

      const res = await sendBg<GenerateSummaryResponse>({
        type: 'GENERATE_SUMMARY',
        videoId: transcript.videoId,
        videoTitle: transcript.videoTitle,
        channelName: transcript.channelName,
        cues: transcript.cues,
        settings,
        forceRefresh,
      });

      if (!res.ok) {
        throw new Error(res.error);
      }

      renderSummary(res.summary);
    } catch (err) {
      sumLoading.classList.add('hidden');
      sumError.textContent =
        err instanceof Error ? err.message : 'Не удалось создать конспект.';
      sumError.classList.remove('hidden');
      btnSummarize.textContent = activeSummary ? 'Обновить конспект' : 'Сделать конспект';
      if (activeSummary) {
        sumResult.classList.remove('hidden');
      }
    } finally {
      btnSummarize.disabled = false;
    }
  };

  btnSummarize.addEventListener('click', () => {
    void runSummary(Boolean(activeSummary));
  });

  btnCopyMd.addEventListener('click', async () => {
    if (!activeSummary) return;
    const md = formatSummaryMarkdown(
      activeSummary,
      currentTabStatus?.videoTitle || sumVideoTitle.textContent || 'Конспект',
      currentTabUrl,
    );
    try {
      await navigator.clipboard.writeText(md);
      btnCopyMd.textContent = 'OK';
      setTimeout(() => {
        btnCopyMd.textContent = 'MD';
      }, 1400);
    } catch {
      // Ignore clipboard failure
    }
  });

  // --- Live tab status ---
  const refreshTabStatus = async () => {
    try {
      const tab = await getActiveYouTubeTab();
      if (!tab) {
        currentTabStatus = null;
        tabStatusEl.textContent = 'Откройте обычное видео YouTube';
        return;
      }

      currentTabUrl = tab.url;
      const status = await sendBg<TabVideoStatus | null>({
        type: 'GET_TAB_STATUS',
        tabId: tab.id,
      });

      currentTabStatus = status;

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
