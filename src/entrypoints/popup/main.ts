import { formatProviderLabel, loadSettings, saveSettings } from '../../lib/storage';
import type { ContentRequest, PageStatus } from '../../types/messages';
import type { DisplayMode } from '../../types/settings';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

async function getActiveTabId(): Promise<number | null> {
  // lastFocusedWindow надёжнее currentWindow для popup в Zen/Firefox
  for (const query of [
    { active: true, lastFocusedWindow: true },
    { active: true, currentWindow: true },
  ] as const) {
    try {
      const tabs = await browser.tabs.query(query);
      const tab = tabs.find((t) => typeof t.id === 'number' && /^https?:/.test(t.url ?? ''));
      if (tab?.id !== undefined) return tab.id;
    } catch {
      /* пробуем следующий вариант */
    }
  }
  return null;
}

/** Вкладка открыта до установки/перезагрузки расширения — инжектим скрипт сами */
async function injectContentScript(tabId: number): Promise<boolean> {
  try {
    const scripting = (browser as unknown as {
      scripting?: {
        executeScript: (args: { target: { tabId: number }; files: string[] }) => Promise<unknown>;
      };
    }).scripting;
    if (!scripting) return false;
    await scripting.executeScript({ target: { tabId }, files: ['content-scripts/page.js'] });
    return true;
  } catch {
    return false;
  }
}

async function sendToTab<T>(tabId: number, req: ContentRequest): Promise<T | null> {
  try {
    const res = (await browser.tabs.sendMessage(tabId, req)) as T | undefined;
    if (res !== undefined && res !== null) return res;
    throw new Error('empty response');
  } catch {
    // Нет слушателя на странице — пробуем инжект и повторяем один раз
    if (await injectContentScript(tabId)) {
      try {
        const res = (await browser.tabs.sendMessage(tabId, req)) as T | undefined;
        return res ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function initPopup(): Promise<void> {
  const pageTitle = $<HTMLDivElement>('page-title');
  const btnTranslate = $<HTMLButtonElement>('btn-translate');
  const btnRestore = $<HTMLButtonElement>('btn-restore');
  const btnOptions = $<HTMLButtonElement>('btn-options');
  const statusText = $<HTMLSpanElement>('status-text');
  const statusDot = $<HTMLSpanElement>('status-dot');
  const providerLabel = $<HTMLSpanElement>('provider-label');
  const progressWrap = $<HTMLDivElement>('progress-wrap');
  const progressBar = $<HTMLDivElement>('progress-bar');
  const modeReplace = $<HTMLButtonElement>('mode-replace');
  const modeBilingual = $<HTMLButtonElement>('mode-bilingual');
  const autoTranslate = $<HTMLInputElement>('auto-translate');

  let settings = await loadSettings();
  providerLabel.textContent = formatProviderLabel(settings);
  autoTranslate.checked = settings.autoTranslate;
  autoTranslate.addEventListener('change', () => {
    void saveSettings({ autoTranslate: autoTranslate.checked }).then((next) => {
      settings = next;
    });
  });

  const paintMode = () => {
    modeReplace.classList.toggle('active', settings.displayMode === 'replace');
    modeBilingual.classList.toggle('active', settings.displayMode === 'bilingual');
  };
  paintMode();

  const tabId = await getActiveTabId();
  let pollTimer: number | undefined;

  // Выбор режима действует сразу: переведённая страница перерисуется без сети,
  // непереведённая — начнёт переводиться в выбранном режиме
  const setMode = async (mode: DisplayMode) => {
    settings = await saveSettings({ displayMode: mode });
    paintMode();
    if (tabId !== null) {
      await sendToTab(tabId, { type: 'CONTENT_SET_MODE', mode });
    }
  };
  modeReplace.addEventListener('click', () => void setMode('replace'));
  modeBilingual.addEventListener('click', () => void setMode('bilingual'));

  const paintStatus = (st: PageStatus | null) => {
    if (!st) {
      statusText.textContent =
        tabId === null
          ? 'Открой обычную веб-страницу — на служебных вкладках (about:) расширение не работает'
          : 'Скрипт не отвечает на этой вкладке. Обнови страницу (F5) после перезагрузки расширения';
      statusDot.className = 'dot err';
      btnTranslate.disabled = true;
      return;
    }
    btnTranslate.disabled = false;
    pageTitle.textContent = st.title || st.url;
    statusText.textContent = st.message;
    statusDot.className =
      'dot ' + (st.state === 'done' ? 'ok' : st.state === 'error' ? 'err' : st.state === 'idle' ? '' : 'busy');
    btnTranslate.disabled = st.state === 'translating' || st.state === 'collecting';
    if (st.total > 0) {
      progressWrap.classList.remove('hidden');
      progressBar.style.width = `${Math.round((st.translated / st.total) * 100)}%`;
    } else {
      progressWrap.classList.add('hidden');
    }
  };

  const refresh = async () => {
    if (tabId === null) return paintStatus(null);
    paintStatus(await sendToTab<PageStatus>(tabId, { type: 'CONTENT_GET_STATUS' }));
  };
  await refresh();

  btnTranslate.addEventListener('click', async () => {
    if (tabId === null) return;
    await sendToTab(tabId, { type: 'CONTENT_TRANSLATE_PAGE' });
    await refresh();
    pollTimer = window.setInterval(async () => {
      await refresh();
      const st = tabId === null ? null : await sendToTab<PageStatus>(tabId, { type: 'CONTENT_GET_STATUS' });
      if (!st || st.state === 'done' || st.state === 'error' || st.state === 'idle') {
        window.clearInterval(pollTimer);
      }
    }, 600);
  });

  btnRestore.addEventListener('click', async () => {
    if (tabId === null) return;
    await sendToTab(tabId, { type: 'CONTENT_RESTORE_PAGE' });
    await refresh();
  });

  btnOptions.addEventListener('click', () => {
    void browser.runtime.openOptionsPage().catch(() => browser.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE' }));
  });
}

void initPopup();
