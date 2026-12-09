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

type PopupView = 'subs' | 'summary' | 'engine';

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

function formatEngineLabel(s: ExtensionSettings, resolvedModel?: string): string {
  switch (s.provider) {
    case 'google':
      return 'Google Translate';
    case 'lmstudio': {
      const m = resolvedModel || s.lmstudio.model || 'auto';
      return m === 'auto' ? 'LM Studio (auto)' : `LM Studio · ${m}`;
    }
    case 'openai':
      return s.openai.model || 'OpenAI API';
    case 'gemini':
      return s.gemini.model || 'Gemini API';
  }
}

async function initPopup(): Promise<void> {
  // Navigation
  const navSubs = $<HTMLButtonElement>('nav-subs');
  const navSummary = $<HTMLButtonElement>('nav-summary');
  const navEngine = $<HTMLButtonElement>('nav-engine');
  const btnClearCache = $<HTMLButtonElement>('btn-clear-cache');
  const bottomSummaryBtn = $<HTMLButtonElement>('bottom-summary-btn');
  const bottomEngineBtn = $<HTMLButtonElement>('bottom-engine-btn');

  // Views
  const viewSubs = $<HTMLElement>('view-subs');
  const viewSummary = $<HTMLElement>('view-summary');
  const viewEngine = $<HTMLElement>('view-engine');

  // Home (subs)
  const heroToggle = $<HTMLButtonElement>('hero-toggle');
  const heroBadge = $<HTMLSpanElement>('hero-badge');
  const heroSub = $<HTMLSpanElement>('hero-sub');
  const opacityRange = $<HTMLInputElement>('opacity-range');
  const opacityValue = $<HTMLSpanElement>('opacity-value');
  const openEngineRow = $<HTMLButtonElement>('open-engine-row');
  const engineSummaryEl = $<HTMLSpanElement>('engine-summary');

  // Engine
  const btnEngineBack = $<HTMLButtonElement>('btn-engine-back');
  const providerSelect = $<HTMLSelectElement>('provider-select');
  const targetLang = $<HTMLSelectElement>('target-lang');
  const targetHint = $<HTMLDivElement>('target-hint');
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

  const updateTargetHint = () => {
    targetHint.classList.toggle(
      'hidden',
      targetLang.value === 'ru' || providerSelect.value === 'google',
    );
  };

  // Summary
  const sumVideoTitle = $<HTMLDivElement>('sum-video-title');
  const btnSummarize = $<HTMLButtonElement>('btn-summarize');
  const btnCopyMd = $<HTMLButtonElement>('btn-copy-md');
  const btnRefreshSummary = $<HTMLButtonElement>('btn-refresh-summary');
  const sumError = $<HTMLDivElement>('sum-error');
  const sumLoading = $<HTMLDivElement>('sum-loading');
  const sumResult = $<HTMLDivElement>('sum-result');
  const sumTldr = $<HTMLParagraphElement>('sum-tldr');
  const sumChapters = $<HTMLDivElement>('sum-chapters');

  // Permissions & Footer
  const permBanner = $<HTMLElement>('perm-banner');
  const btnGrantPerms = $<HTMLButtonElement>('btn-grant-perms');
  const statusPill = $<HTMLDivElement>('status-pill');
  const statusDot = $<HTMLSpanElement>('status-dot');
  const tabStatusEl = $<HTMLSpanElement>('tab-status');

  let settings: ExtensionSettings = await loadSettings();
  let currentTabStatus: TabVideoStatus | null = null;
  let currentTabUrl = '';
  let activeSummary: VideoSummary | null = null;
  let currentView: PopupView = 'subs';

  // --- View switcher ---
  const setView = (view: PopupView) => {
    currentView = view;
    viewSubs.classList.toggle('hidden', view !== 'subs');
    viewSummary.classList.toggle('hidden', view !== 'summary');
    viewEngine.classList.toggle('hidden', view !== 'engine');

    navSubs.classList.toggle('active', view === 'subs');
    navSummary.classList.toggle('active', view === 'summary');
    navEngine.classList.toggle('active', view === 'engine');

    if (view === 'summary') {
      void loadSummaryViewState();
    }
  };

  navSubs.addEventListener('click', () => setView('subs'));
  navSummary.addEventListener('click', () => setView('summary'));
  navEngine.addEventListener('click', () => setView('engine'));
  openEngineRow.addEventListener('click', () => setView('engine'));
  btnEngineBack.addEventListener('click', () => setView('subs'));

  bottomSummaryBtn.addEventListener('click', () =>
    setView(currentView === 'summary' ? 'subs' : 'summary'),
  );
  bottomEngineBtn.addEventListener('click', () =>
    setView(currentView === 'engine' ? 'subs' : 'engine'),
  );

  // --- Sync UI with settings ---
  const syncHeroAndSummary = () => {
    heroBadge.classList.toggle('is-on', settings.enabled);
    heroBadge.classList.toggle('is-off', !settings.enabled);
    heroSub.textContent = settings.enabled ? 'Включено · Alt+R' : 'Выключено · Alt+R';
    engineSummaryEl.textContent = formatEngineLabel(
      settings,
      currentTabStatus?.resolvedModel,
    );
  };

  const syncEnginePanels = (provider: ProviderId) => {
    panelLmStudio.classList.toggle('hidden', provider !== 'lmstudio');
    panelOpenAi.classList.toggle('hidden', provider !== 'openai');
    panelGemini.classList.toggle('hidden', provider !== 'gemini');
    testResult.classList.add('hidden');
  };

  const populateForm = (s: ExtensionSettings) => {
    const pct = Math.round(s.bgOpacity * 100);
    opacityRange.value = String(pct);
    opacityValue.textContent = `${pct}%`;

    providerSelect.value = s.provider;
    lmsUrl.value = s.lmstudio.baseUrl;
    lmsModel.value = s.lmstudio.model;
    oaiUrl.value = s.openai.baseUrl;
    oaiKey.value = s.openai.apiKey;
    oaiModel.value = s.openai.model;
    gemKey.value = s.gemini.apiKey;
    gemModel.value = s.gemini.model;

    syncEnginePanels(s.provider);
    targetLang.value = s.translationTarget ?? 'ru';
    updateTargetHint();
    syncHeroAndSummary();
  };

  populateForm(settings);

  // --- Permissions check ---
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

  // --- Interactions ---
  heroToggle.addEventListener('click', async () => {
    settings = await saveSettings({ enabled: !settings.enabled });
    syncHeroAndSummary();
    void refreshTabStatus();
  });

  opacityRange.addEventListener('input', () => {
    const pct = Number(opacityRange.value);
    opacityValue.textContent = `${pct}%`;
    void saveSettings({ bgOpacity: pct / 100 }).then((s) => {
      settings = s;
    });
  });

  providerSelect.addEventListener('change', async () => {
    const provider = providerSelect.value as ProviderId;
    syncEnginePanels(provider);
    updateTargetHint();
    settings = await saveSettings({ provider });
    syncHeroAndSummary();
    void refreshTabStatus();
  });

  targetLang.addEventListener('change', async () => {
    updateTargetHint();
    settings = await saveSettings({
      translationTarget: targetLang.value as 'ru' | 'uk' | 'be',
    });
    syncHeroAndSummary();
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
      model: gemModel.value.trim() || 'gemini-3.5-flash-lite',
    },
  });

  const scheduleFieldsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      settings = await saveSettings(collectFieldsPatch());
      syncHeroAndSummary();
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
    syncHeroAndSummary();

    const permitted = await ensureProviderHostPermission(settings);
    if (!permitted) {
      testResult.textContent = 'Нет разрешения на домен API.';
      testResult.className = 'inline-notice err';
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
      testResult.className = `inline-notice ${res.ok ? 'ok' : 'err'}`;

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
        err instanceof Error ? err.message : 'Ошибка соединения';
      testResult.className = 'inline-notice err';
    } finally {
      btnTest.disabled = false;
      btnTest.textContent = 'Проверить соединение';
    }
  });

  btnClearCache.addEventListener('click', async () => {
    await sendBg({ type: 'CLEAR_CACHE' });
    activeSummary = null;
    sumResult.classList.add('hidden');
    btnCopyMd.classList.add('hidden');
    btnRefreshSummary.classList.add('hidden');
    btnSummarize.classList.remove('hidden');

    btnClearCache.classList.add('flash-ok');
    const prevStatus = tabStatusEl.textContent;
    tabStatusEl.textContent = 'Кэш очищен';
    setTimeout(() => {
      btnClearCache.classList.remove('flash-ok');
      tabStatusEl.textContent = prevStatus || 'Готово';
    }, 1300);
  });

  // --- Summary view ---
  const renderSummary = (summary: VideoSummary) => {
    activeSummary = summary;
    sumError.classList.add('hidden');
    sumLoading.classList.add('hidden');
    btnSummarize.classList.add('hidden');
    sumResult.classList.remove('hidden');
    btnCopyMd.classList.remove('hidden');
    btnRefreshSummary.classList.remove('hidden');

    sumTldr.textContent = summary.tldr || 'Краткое содержание по главам:';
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

  const loadSummaryViewState = async () => {
    const tab = await getActiveYouTubeTab();
    if (!tab) {
      sumVideoTitle.textContent = 'Откройте обычное видео YouTube';
      btnSummarize.disabled = true;
      btnSummarize.classList.remove('hidden');
      sumResult.classList.add('hidden');
      btnCopyMd.classList.add('hidden');
      btnRefreshSummary.classList.add('hidden');
      return;
    }

    currentTabUrl = tab.url;
    btnSummarize.disabled = false;

    if (currentTabStatus?.videoId) {
      sumVideoTitle.textContent = currentTabStatus.videoTitle || 'Текущее видео';
      const cached = await sendBg<VideoSummary | null>({
        type: 'GET_CACHED_SUMMARY',
        videoId: currentTabStatus.videoId,
        settings,
      });
      if (cached) {
        renderSummary(cached);
        return;
      }
    }

    activeSummary = null;
    sumResult.classList.add('hidden');
    btnCopyMd.classList.add('hidden');
    btnRefreshSummary.classList.add('hidden');
    btnSummarize.classList.remove('hidden');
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
    btnSummarize.classList.add('hidden');
    sumLoading.classList.remove('hidden');

    try {
      const transcript = await sendBg<TabTranscriptPayload | null>({
        type: 'GET_TAB_TRANSCRIPT',
        tabId: tab.id,
      });

      if (!transcript || transcript.cues.length === 0) {
        throw new Error('Английские субтитры видео не найдены.');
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
      if (activeSummary) {
        sumResult.classList.remove('hidden');
      } else {
        btnSummarize.classList.remove('hidden');
      }
    }
  };

  btnSummarize.addEventListener('click', () => void runSummary(false));
  btnRefreshSummary.addEventListener('click', () => void runSummary(true));

  btnCopyMd.addEventListener('click', async () => {
    if (!activeSummary) return;
    const md = formatSummaryMarkdown(
      activeSummary,
      currentTabStatus?.videoTitle || sumVideoTitle.textContent || 'Конспект',
      currentTabUrl,
    );
    try {
      await navigator.clipboard.writeText(md);
      btnCopyMd.textContent = '✓';
      setTimeout(() => {
        btnCopyMd.textContent = 'MD';
      }, 1300);
    } catch {
      // Ignore clipboard failure
    }
  });

  // --- Bottom status pill ---
  const refreshTabStatus = async () => {
    try {
      const tab = await getActiveYouTubeTab();
      if (!tab) {
        currentTabStatus = null;
        statusDot.className = 'dot';
        tabStatusEl.textContent = 'Нет видео YouTube';
        statusPill.title = 'Откройте обычное видео youtube.com/watch';
        syncHeroAndSummary();
        return;
      }

      currentTabUrl = tab.url;
      const status = await sendBg<TabVideoStatus | null>({
        type: 'GET_TAB_STATUS',
        tabId: tab.id,
      });
      currentTabStatus = status;
      syncHeroAndSummary();

      if (!status || !status.videoId) {
        statusDot.className = 'dot';
        tabStatusEl.textContent = 'Обновите вкладку';
        statusPill.title = 'Обновите вкладку YouTube для запуска';
        return;
      }

      const rate =
        status.playbackRate && Math.abs(status.playbackRate - 1) > 0.05
          ? ` · ${status.playbackRate.toFixed(1).replace(/\.0$/, '')}x`
          : '';
      const progress =
        status.totalChunks > 0
          ? ` ${status.translatedChunks}/${status.totalChunks}`
          : '';

      if (status.status === 'ready') {
        statusDot.className = 'dot ok';
        tabStatusEl.textContent = `Активно${progress}${rate}`;
      } else if (status.status === 'translating' || status.status === 'loading_track') {
        statusDot.className = 'dot busy';
        tabStatusEl.textContent = `Перевод${progress}${rate}`;
      } else if (status.status === 'error' || status.status === 'no_english_captions') {
        statusDot.className = 'dot err';
        tabStatusEl.textContent = status.message;
      } else {
        statusDot.className = 'dot';
        tabStatusEl.textContent = status.message;
      }

      statusPill.title = `${status.message}${progress}${rate}`;
    } catch {
      statusDot.className = 'dot';
      tabStatusEl.textContent = 'Недоступно';
    }
  };

  await refreshTabStatus();
}

void initPopup();
