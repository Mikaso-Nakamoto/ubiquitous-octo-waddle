import { formatSummaryMarkdown, formatTimestamp } from '../lib/summary';
import type { VideoSummary } from '../types/captions';
import type {
  GenerateSummaryResponse,
  HealthCheckResponse,
  TabVideoStatus,
} from '../types/messages';
import type { ExtensionSettings, ProviderId } from '../types/settings';

type MenuView = 'main' | 'engine' | 'summary';

export interface PlayerMenuCallbacks {
  getSettings: () => ExtensionSettings;
  updateSettings: (patch: Partial<ExtensionSettings>) => Promise<ExtensionSettings>;
  getStatus: () => TabVideoStatus;
  seekTo: (timeSec: number) => void;
  testConnection: (settings: ExtensionSettings) => Promise<HealthCheckResponse>;
  getCachedSummary: (
    videoId: string,
    settings: ExtensionSettings,
  ) => Promise<VideoSummary | null>;
  generateSummary: (forceRefresh: boolean) => Promise<GenerateSummaryResponse>;
  clearCache: () => Promise<void>;
  onOpenChange?: (open: boolean) => void;
}

function formatEngineShort(s: ExtensionSettings, resolvedModel?: string): string {
  switch (s.provider) {
    case 'google':
      return 'Google';
    case 'lmstudio': {
      const m = resolvedModel || s.lmstudio.model || 'auto';
      return m === 'auto' ? 'LM Studio' : m;
    }
    case 'openai':
      return s.openai.model || 'OpenAI';
    case 'gemini':
      return s.gemini.model || 'Gemini';
  }
}

const MENU_CSS = `
:host {
  all: initial;
  font-family: "YouTube Noto", "Roboto", "Inter", system-ui, -apple-system, sans-serif;
}

* {
  box-sizing: border-box;
}

.panel {
  position: absolute;
  right: 12px;
  bottom: 62px;
  width: 304px;
  max-height: min(440px, calc(100% - 88px));
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: rgba(28, 28, 30, 0.78);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  border: 1px solid rgba(255, 255, 255, 0.11);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  color: #f4f4f5;
  font-size: 13px;
  line-height: 1.35;
  overflow: hidden;
  opacity: 0;
  transform: translateY(6px) scale(0.985);
  pointer-events: none;
  visibility: hidden;
  transition: opacity 130ms ease, transform 130ms ease, width 150ms ease, visibility 130ms;
  -webkit-font-smoothing: antialiased;
}

.panel.open {
  opacity: 1;
  transform: translateY(0) scale(1);
  pointer-events: auto;
  visibility: visible;
}

.panel.wide {
  width: 336px;
}

.hidden {
  display: none !important;
}

.view {
  display: flex;
  flex-direction: column;
  padding: 8px 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}

/* Native YouTube settings row style */
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 40px;
  padding: 7px 14px;
  border: none;
  background: transparent;
  color: #f4f4f5;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.row:hover {
  background: rgba(255, 255, 255, 0.1);
}

.row.static {
  cursor: default;
}

.row.static:hover {
  background: rgba(255, 255, 255, 0.05);
}

.row-icon {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.9);
}

.row-icon svg {
  width: 18px;
  height: 18px;
}

.row-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-right {
  display: flex;
  align-items: center;
  gap: 5px;
  color: rgba(255, 255, 255, 0.68);
  font-size: 12.5px;
  flex-shrink: 0;
  max-width: 145px;
}

.row-value {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chevron {
  font-size: 16px;
  line-height: 1;
  opacity: 0.75;
}

/* Toggle switch (matches YouTube's pill switch in image-21) */
.yt-switch {
  position: relative;
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.28);
  flex-shrink: 0;
  transition: background-color 150ms ease;
}

.yt-switch::after {
  content: "";
  position: absolute;
  left: 2px;
  top: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  transition: transform 150ms ease;
}

.yt-switch.on {
  background: #f59e0b;
}

.yt-switch.on::after {
  transform: translateX(16px);
}

/* Opacity inline slider row */
.slider-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 132px;
  flex-shrink: 0;
}

input[type="range"] {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: #f59e0b;
  cursor: pointer;
  margin: 0;
}

.pct {
  width: 32px;
  text-align: right;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.72);
  font-variant-numeric: tabular-nums;
}

/* Divider + status footer */
.divider {
  height: 1px;
  margin: 4px 14px;
  background: rgba(255, 255, 255, 0.1);
}

.status-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px 4px;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.62);
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.4);
  flex-shrink: 0;
}

.dot.ok { background: #4ade80; }
.dot.busy { background: #f59e0b; }
.dot.err { background: #f87171; }

.status-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Submenu header (matches YouTube's ‹ Back header) */
.sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 10px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  margin-bottom: 6px;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #f4f4f5;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.back-btn:hover {
  background: rgba(255, 255, 255, 0.1);
}

.head-actions {
  display: flex;
  gap: 5px;
}

.mini-btn {
  border: none;
  border-radius: 7px;
  padding: 4px 8px;
  background: rgba(255, 255, 255, 0.1);
  color: #f4f4f5;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.mini-btn:hover {
  background: rgba(255, 255, 255, 0.18);
}

/* Engine submenu body */
.sub-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 14px 6px;
}

.field-label {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.58);
  margin-bottom: -4px;
}

.input {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
  font: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.input:focus {
  border-color: rgba(245, 158, 11, 0.65);
  background: rgba(255, 255, 255, 0.12);
}

.input option {
  background: #202024;
  color: #ffffff;
}

.fields-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.action-btn {
  width: 100%;
  padding: 8px 12px;
  border: none;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
}

.action-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.2);
}

.action-btn:disabled {
  opacity: 0.55;
  cursor: wait;
}

.action-btn.amber {
  background: #f59e0b;
  color: #16130e;
  font-weight: 600;
}

.action-btn.amber:hover:not(:disabled) {
  background: #fbbf24;
}

.notice {
  font-size: 11.5px;
  padding: 7px 9px;
  border-radius: 8px;
  word-break: break-word;
}

.notice.ok {
  background: rgba(74, 222, 128, 0.16);
  color: #86efac;
}

.notice.err {
  background: rgba(248, 113, 113, 0.16);
  color: #fca5a5;
}

/* Summary submenu */
.sum-loading {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.06);
}

.shimmer {
  height: 10px;
  border-radius: 5px;
  background: linear-gradient(90deg, rgba(255,255,255,0.08) 25%, rgba(255,255,255,0.18) 50%, rgba(255,255,255,0.08) 75%);
  background-size: 200% 100%;
  animation: bfShimmer 1.3s ease-in-out infinite;
}

.w-85 { width: 85%; }
.w-60 { width: 60%; }

@keyframes bfShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.loading-caption {
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.6);
}

.tldr {
  margin: 0;
  padding: 9px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.07);
  font-size: 12px;
  color: rgba(255, 255, 255, 0.9);
  line-height: 1.44;
}

.chapters {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.chapter {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.06);
  color: #ffffff;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.chapter:hover {
  background: rgba(255, 255, 255, 0.14);
}

.ts-pill {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 600;
  margin-top: 1px;
}

.ch-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.ch-title {
  font-size: 12px;
  font-weight: 600;
  color: #ffffff;
}

.ch-bullet {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.65);
  line-height: 1.35;
}
`;

export class PlayerSettingsMenu {
  private callbacks: PlayerMenuCallbacks;
  private playerEl: HTMLElement | null = null;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private panelEl: HTMLDivElement | null = null;

  private isOpen = false;
  private activeSummary: VideoSummary | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private onDocPointerDown = (e: Event) => {
    if (!this.isOpen) return;
    const path = e.composedPath();
    if (this.hostEl && path.includes(this.hostEl)) return;
    // Let the RU button's own click handler toggle cleanly
    for (const target of path) {
      if (target instanceof HTMLElement && target.id === 'yt-ru-subs-player-btn') {
        return;
      }
    }
    this.close();
  };

  private onDocKeyDown = (e: KeyboardEvent) => {
    if (this.isOpen && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  constructor(callbacks: PlayerMenuCallbacks) {
    this.callbacks = callbacks;
  }

  mount(playerEl: HTMLElement): void {
    if (this.playerEl === playerEl && this.hostEl && playerEl.contains(this.hostEl)) {
      return;
    }

    this.unmount();
    this.playerEl = playerEl;

    const host = document.createElement('div');
    host.dataset.babelFishPlayerMenu = 'true';
    host.style.cssText =
      'position:absolute;inset:0;z-index:68;pointer-events:none;overflow:visible;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${MENU_CSS}</style>${this.buildMarkup()}`;

    playerEl.appendChild(host);
    this.hostEl = host;
    this.shadow = shadow;
    this.panelEl = shadow.querySelector<HTMLDivElement>('.panel');

    this.bindEvents();
    document.addEventListener('pointerdown', this.onDocPointerDown, true);
    document.addEventListener('keydown', this.onDocKeyDown, true);
    this.syncFromState();
  }

  unmount(): void {
    document.removeEventListener('pointerdown', this.onDocPointerDown, true);
    document.removeEventListener('keydown', this.onDocKeyDown, true);
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.hostEl?.remove();
    this.hostEl = null;
    this.shadow = null;
    this.panelEl = null;
    this.playerEl = null;
    this.isOpen = false;
    this.activeSummary = null;
  }

  resetForNewVideo(): void {
    this.activeSummary = null;
    if (this.isOpen) {
      this.close();
    }
  }

  toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  open(initialView: MenuView = 'main'): void {
    if (!this.panelEl) return;
    // Close YouTube's native settings popup if it's currently open
    const ytSettings = this.playerEl?.querySelector<HTMLElement>('.ytp-settings-menu');
    if (ytSettings && ytSettings.style.display !== 'none') {
      const gearBtn = this.playerEl?.querySelector<HTMLButtonElement>('.ytp-settings-button');
      gearBtn?.click();
    }

    this.isOpen = true;
    this.setView(initialView);
    this.syncFromState();
    this.panelEl.classList.add('open');
    this.callbacks.onOpenChange?.(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.panelEl?.classList.remove('open');
    this.callbacks.onOpenChange?.(false);
  }

  syncFromState(): void {
    if (!this.shadow) return;
    const settings = this.callbacks.getSettings();
    const status = this.callbacks.getStatus();

    const sw = this.q<HTMLSpanElement>('#bf-switch');
    sw?.classList.toggle('on', settings.enabled);

    const range = this.q<HTMLInputElement>('#bf-opacity');
    const pct = Math.round(settings.bgOpacity * 100);
    if (range && document.activeElement !== range) {
      range.value = String(pct);
    }
    const pctEl = this.q<HTMLSpanElement>('#bf-opacity-val');
    if (pctEl) pctEl.textContent = `${pct}%`;

    const engineVal = this.q<HTMLSpanElement>('#bf-engine-val');
    if (engineVal) {
      engineVal.textContent = formatEngineShort(settings, status.resolvedModel);
    }

    // Status bar
    const dot = this.q<HTMLSpanElement>('#bf-dot');
    const statusText = this.q<HTMLSpanElement>('#bf-status');
    if (dot && statusText) {
      const rate =
        status.playbackRate && Math.abs(status.playbackRate - 1) > 0.05
          ? ` · ${status.playbackRate.toFixed(1).replace(/\.0$/, '')}x`
          : '';
      const progress =
        status.totalChunks > 0
          ? ` ${status.translatedChunks}/${status.totalChunks}`
          : '';

      if (status.status === 'ready') {
        dot.className = 'dot ok';
        statusText.textContent = `Активно${progress}${rate}`;
      } else if (status.status === 'translating' || status.status === 'loading_track') {
        dot.className = 'dot busy';
        statusText.textContent = `Перевод${progress}${rate}`;
      } else if (status.status === 'error' || status.status === 'no_english_captions') {
        dot.className = 'dot err';
        statusText.textContent = status.message;
      } else {
        dot.className = 'dot';
        statusText.textContent = status.message;
      }
      statusText.title = `${status.message}${progress}${rate}`;
    }

    // Engine form fields (don't clobber active typing)
    this.syncEngineFormIfIdle(settings);
  }

  private q<T extends HTMLElement>(selector: string): T | null {
    return this.shadow?.querySelector<T>(selector) ?? null;
  }

  private setView(next: MenuView): void {
    this.q('#bf-view-main')?.classList.toggle('hidden', next !== 'main');
    this.q('#bf-view-engine')?.classList.toggle('hidden', next !== 'engine');
    this.q('#bf-view-summary')?.classList.toggle('hidden', next !== 'summary');
    this.panelEl?.classList.toggle('wide', next === 'summary');

    if (next === 'engine') {
      this.syncEngineFormForce(this.callbacks.getSettings());
    } else if (next === 'summary') {
      void this.loadSummaryView();
    }
  }

  private syncEngineFormIfIdle(s: ExtensionSettings): void {
    const active = this.shadow?.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT')) {
      return;
    }
    this.syncEngineFormForce(s);
  }

  private syncEngineFormForce(s: ExtensionSettings): void {
    const sel = this.q<HTMLSelectElement>('#bf-provider');
    if (sel) sel.value = s.provider;
    const setVal = (id: string, val: string) => {
      const el = this.q<HTMLInputElement>(id);
      if (el) el.value = val;
    };
    setVal('#bf-lms-url', s.lmstudio.baseUrl);
    setVal('#bf-lms-model', s.lmstudio.model);
    setVal('#bf-oai-url', s.openai.baseUrl);
    setVal('#bf-oai-key', s.openai.apiKey);
    setVal('#bf-oai-model', s.openai.model);
    setVal('#bf-gem-key', s.gemini.apiKey);
    setVal('#bf-gem-model', s.gemini.model);
    this.toggleProviderPanels(s.provider);
  }

  private toggleProviderPanels(provider: ProviderId): void {
    this.q('#bf-p-lmstudio')?.classList.toggle('hidden', provider !== 'lmstudio');
    this.q('#bf-p-openai')?.classList.toggle('hidden', provider !== 'openai');
    this.q('#bf-p-gemini')?.classList.toggle('hidden', provider !== 'gemini');
    this.q('#bf-test-res')?.classList.add('hidden');
  }

  private collectEnginePatch(): Partial<ExtensionSettings> {
    const val = (id: string, fallback: string) =>
      this.q<HTMLInputElement>(id)?.value.trim() || fallback;
    const provider = (this.q<HTMLSelectElement>('#bf-provider')?.value ??
      'google') as ProviderId;
    return {
      provider,
      lmstudio: {
        baseUrl: val('#bf-lms-url', 'http://127.0.0.1:1234/v1'),
        model: val('#bf-lms-model', 'auto'),
      },
      openai: {
        baseUrl: val('#bf-oai-url', 'https://api.openai.com/v1'),
        apiKey: this.q<HTMLInputElement>('#bf-oai-key')?.value.trim() ?? '',
        model: val('#bf-oai-model', 'gpt-4o-mini'),
      },
      gemini: {
        apiKey: this.q<HTMLInputElement>('#bf-gem-key')?.value.trim() ?? '',
        model: val('#bf-gem-model', 'gemini-2.5-flash-lite'),
      },
    };
  }

  private scheduleEngineSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.callbacks.updateSettings(this.collectEnginePatch());
    }, 300);
  }

  private async loadSummaryView(): Promise<void> {
    const status = this.callbacks.getStatus();
    const settings = this.callbacks.getSettings();
    const btnGen = this.q<HTMLButtonElement>('#bf-sum-gen');
    const resultEl = this.q<HTMLDivElement>('#bf-sum-result');
    const errEl = this.q<HTMLDivElement>('#bf-sum-err');
    const copyBtn = this.q<HTMLButtonElement>('#bf-sum-copy');
    const refreshBtn = this.q<HTMLButtonElement>('#bf-sum-refresh');

    errEl?.classList.add('hidden');

    if (status.videoId) {
      const cached = await this.callbacks.getCachedSummary(status.videoId, settings);
      if (cached) {
        this.renderSummary(cached);
        return;
      }
    }

    this.activeSummary = null;
    resultEl?.classList.add('hidden');
    copyBtn?.classList.add('hidden');
    refreshBtn?.classList.add('hidden');
    btnGen?.classList.remove('hidden');
  }

  private renderSummary(summary: VideoSummary): void {
    this.activeSummary = summary;
    this.q('#bf-sum-err')?.classList.add('hidden');
    this.q('#bf-sum-loading')?.classList.add('hidden');
    this.q('#bf-sum-gen')?.classList.add('hidden');
    this.q('#bf-sum-result')?.classList.remove('hidden');
    this.q('#bf-sum-copy')?.classList.remove('hidden');
    this.q('#bf-sum-refresh')?.classList.remove('hidden');

    const tldr = this.q<HTMLParagraphElement>('#bf-sum-tldr');
    if (tldr) {
      tldr.textContent = summary.tldr || 'Краткое содержание по главам:';
    }

    const list = this.q<HTMLDivElement>('#bf-sum-chapters');
    if (!list) return;
    list.innerHTML = '';

    for (const ch of summary.chapters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chapter';
      btn.title = `Перейти к ${formatTimestamp(ch.timeSec)}`;

      const pill = document.createElement('span');
      pill.className = 'ts-pill';
      pill.textContent = formatTimestamp(ch.timeSec);

      const body = document.createElement('span');
      body.className = 'ch-body';

      const title = document.createElement('span');
      title.className = 'ch-title';
      title.textContent = ch.title;
      body.appendChild(title);

      if (ch.bullet) {
        const bullet = document.createElement('span');
        bullet.className = 'ch-bullet';
        bullet.textContent = ch.bullet;
        body.appendChild(bullet);
      }

      btn.appendChild(pill);
      btn.appendChild(body);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.seekTo(ch.timeSec);
      });
      list.appendChild(btn);
    }
  }

  private async runSummary(forceRefresh: boolean): Promise<void> {
    this.q('#bf-sum-err')?.classList.add('hidden');
    this.q('#bf-sum-result')?.classList.add('hidden');
    this.q('#bf-sum-gen')?.classList.add('hidden');
    this.q('#bf-sum-loading')?.classList.remove('hidden');

    try {
      const res = await this.callbacks.generateSummary(forceRefresh);
      if (!res.ok) {
        throw new Error(res.error);
      }
      this.renderSummary(res.summary);
    } catch (err) {
      this.q('#bf-sum-loading')?.classList.add('hidden');
      const errEl = this.q<HTMLDivElement>('#bf-sum-err');
      if (errEl) {
        errEl.textContent =
          err instanceof Error ? err.message : 'Не удалось создать конспект.';
        errEl.classList.remove('hidden');
      }
      if (this.activeSummary) {
        this.q('#bf-sum-result')?.classList.remove('hidden');
      } else {
        this.q('#bf-sum-gen')?.classList.remove('hidden');
      }
    }
  }

  private bindEvents(): void {
    const panel = this.panelEl;
    if (!panel) return;

    // Isolate all mouse/keyboard/wheel events from YouTube's player shortcuts
    for (const evName of [
      'click',
      'dblclick',
      'mousedown',
      'pointerdown',
      'keydown',
      'keyup',
      'keypress',
      'wheel',
    ]) {
      panel.addEventListener(evName, (e) => {
        if (evName === 'keydown' && (e as KeyboardEvent).key === 'Escape') {
          this.close();
        }
        e.stopPropagation();
      });
    }

    // Main view actions
    this.q('#bf-row-toggle')?.addEventListener('click', async () => {
      const cur = this.callbacks.getSettings();
      await this.callbacks.updateSettings({ enabled: !cur.enabled });
      this.syncFromState();
    });

    this.q<HTMLInputElement>('#bf-opacity')?.addEventListener('input', (e) => {
      const pct = Number((e.target as HTMLInputElement).value);
      const pctEl = this.q<HTMLSpanElement>('#bf-opacity-val');
      if (pctEl) pctEl.textContent = `${pct}%`;
      void this.callbacks.updateSettings({ bgOpacity: pct / 100 });
    });

    this.q('#bf-row-summary')?.addEventListener('click', () => this.setView('summary'));
    this.q('#bf-row-engine')?.addEventListener('click', () => this.setView('engine'));

    this.q('#bf-row-cache')?.addEventListener('click', async () => {
      const valEl = this.q<HTMLSpanElement>('#bf-cache-val');
      if (valEl) valEl.textContent = '...';
      await this.callbacks.clearCache();
      this.activeSummary = null;
      if (valEl) {
        valEl.textContent = 'Очищено';
        setTimeout(() => {
          valEl.textContent = 'Сброс';
        }, 1400);
      }
    });

    // Back buttons
    this.q('#bf-back-engine')?.addEventListener('click', () => this.setView('main'));
    this.q('#bf-back-summary')?.addEventListener('click', () => this.setView('main'));

    // Engine controls
    this.q<HTMLSelectElement>('#bf-provider')?.addEventListener('change', async (e) => {
      const provider = (e.target as HTMLSelectElement).value as ProviderId;
      this.toggleProviderPanels(provider);
      await this.callbacks.updateSettings({ provider });
      this.syncFromState();
    });

    for (const id of [
      '#bf-lms-url',
      '#bf-lms-model',
      '#bf-oai-url',
      '#bf-oai-key',
      '#bf-oai-model',
      '#bf-gem-key',
      '#bf-gem-model',
    ]) {
      this.q(id)?.addEventListener('input', () => this.scheduleEngineSave());
    }

    this.q<HTMLButtonElement>('#bf-btn-test')?.addEventListener('click', async () => {
      if (this.saveTimer) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      const saved = await this.callbacks.updateSettings(this.collectEnginePatch());
      const btn = this.q<HTMLButtonElement>('#bf-btn-test');
      const resEl = this.q<HTMLDivElement>('#bf-test-res');
      if (!btn || !resEl) return;

      btn.disabled = true;
      btn.textContent = 'Проверка...';
      resEl.classList.add('hidden');

      try {
        const res = await this.callbacks.testConnection(saved);
        resEl.textContent = res.message;
        resEl.className = `notice ${res.ok ? 'ok' : 'err'}`;

        if (saved.provider === 'lmstudio' && Array.isArray(res.models)) {
          const dl = this.q<HTMLDataListElement>('#bf-lms-models');
          if (dl) {
            dl.innerHTML = '';
            const autoOpt = document.createElement('option');
            autoOpt.value = 'auto';
            dl.appendChild(autoOpt);
            for (const m of res.models) {
              const opt = document.createElement('option');
              opt.value = m;
              dl.appendChild(opt);
            }
          }
        }
      } catch (err) {
        resEl.textContent =
          err instanceof Error ? err.message : 'Ошибка соединения';
        resEl.className = 'notice err';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Проверить соединение';
        this.syncFromState();
      }
    });

    // Summary actions
    this.q('#bf-sum-gen')?.addEventListener('click', () => void this.runSummary(false));
    this.q('#bf-sum-refresh')?.addEventListener('click', () => void this.runSummary(true));
    this.q<HTMLButtonElement>('#bf-sum-copy')?.addEventListener('click', async () => {
      if (!this.activeSummary) return;
      const status = this.callbacks.getStatus();
      const md = formatSummaryMarkdown(
        this.activeSummary,
        status.videoTitle || 'Конспект',
        location.href,
      );
      const copyBtn = this.q<HTMLButtonElement>('#bf-sum-copy');
      try {
        await navigator.clipboard.writeText(md);
        if (copyBtn) {
          copyBtn.textContent = '✓';
          setTimeout(() => {
            copyBtn.textContent = 'MD';
          }, 1300);
        }
      } catch {
        // Ignore clipboard errors
      }
    });
  }

  private buildMarkup(): string {
    return `
      <div class="panel" role="dialog" aria-label="Настройки Babel Fish">
        <!-- MAIN MENU -->
        <div id="bf-view-main" class="view">
          <button type="button" id="bf-row-toggle" class="row">
            <span class="row-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="3"/>
                <path d="M7 13h4M13 13h4M7 16h7"/>
              </svg>
            </span>
            <span class="row-label">Русские субтитры</span>
            <span id="bf-switch" class="yt-switch"></span>
          </button>

          <div class="row static">
            <span class="row-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="8"/>
                <path d="M12 4v16"/>
                <path d="M12 4a8 8 0 0 1 0 16" fill="currentColor" fill-opacity="0.35"/>
              </svg>
            </span>
            <span class="row-label">Подложка</span>
            <div class="slider-wrap">
              <input type="range" id="bf-opacity" min="0" max="100" step="5" value="75" />
              <span id="bf-opacity-val" class="pct">75%</span>
            </div>
          </div>

          <button type="button" id="bf-row-summary" class="row">
            <span class="row-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z"/>
                <path d="M5 19h14"/>
              </svg>
            </span>
            <span class="row-label">Конспект видео</span>
            <span class="row-right">
              <span class="row-value">Таймкоды</span>
              <span class="chevron">›</span>
            </span>
          </button>

          <button type="button" id="bf-row-engine" class="row">
            <span class="row-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <line x1="4" y1="7" x2="20" y2="7"/>
                <circle cx="9" cy="7" r="2" fill="currentColor"/>
                <line x1="4" y1="12" x2="20" y2="12"/>
                <circle cx="15" cy="12" r="2" fill="currentColor"/>
                <line x1="4" y1="17" x2="20" y2="17"/>
                <circle cx="11" cy="17" r="2" fill="currentColor"/>
              </svg>
            </span>
            <span class="row-label">Движок перевода</span>
            <span class="row-right">
              <span id="bf-engine-val" class="row-value">Google</span>
              <span class="chevron">›</span>
            </span>
          </button>

          <button type="button" id="bf-row-cache" class="row">
            <span class="row-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18"/>
                <path d="M8 6V4h8v2"/>
                <path d="M6 6l1 14h10l1-14"/>
              </svg>
            </span>
            <span class="row-label">Кэш переводов</span>
            <span class="row-right">
              <span id="bf-cache-val" class="row-value">Сброс</span>
            </span>
          </button>

          <div class="divider"></div>
          <div class="status-bar">
            <span id="bf-dot" class="dot"></span>
            <span id="bf-status" class="status-text">Babel Fish · Alt+R</span>
          </div>
        </div>

        <!-- ENGINE SUBMENU -->
        <div id="bf-view-engine" class="view hidden">
          <div class="sub-head">
            <button type="button" id="bf-back-engine" class="back-btn">‹ Движок перевода</button>
          </div>
          <div class="sub-body">
            <select id="bf-provider" class="input">
              <option value="google">Google Translate (бесплатно)</option>
              <option value="lmstudio">LM Studio (127.0.0.1:1234)</option>
              <option value="openai">OpenAI-совместимый API</option>
              <option value="gemini">Google Gemini API</option>
            </select>

            <div id="bf-p-lmstudio" class="fields-group hidden">
              <span class="field-label">URL сервера</span>
              <input type="url" id="bf-lms-url" class="input" placeholder="http://127.0.0.1:1234/v1" />
              <span class="field-label">Модель (auto — активная)</span>
              <input type="text" id="bf-lms-model" class="input" list="bf-lms-models" placeholder="auto" />
              <datalist id="bf-lms-models"></datalist>
            </div>

            <div id="bf-p-openai" class="fields-group hidden">
              <span class="field-label">Base URL</span>
              <input type="url" id="bf-oai-url" class="input" placeholder="https://api.openai.com/v1" />
              <span class="field-label">API Key</span>
              <input type="password" id="bf-oai-key" class="input" placeholder="sk-..." autocomplete="off" />
              <span class="field-label">Модель</span>
              <input type="text" id="bf-oai-model" class="input" placeholder="gpt-4o-mini" />
            </div>

            <div id="bf-p-gemini" class="fields-group hidden">
              <span class="field-label">Gemini API Key</span>
              <input type="password" id="bf-gem-key" class="input" placeholder="AIza..." autocomplete="off" />
              <span class="field-label">Модель</span>
              <input type="text" id="bf-gem-model" class="input" placeholder="gemini-2.5-flash-lite" />
            </div>

            <button type="button" id="bf-btn-test" class="action-btn">Проверить соединение</button>
            <div id="bf-test-res" class="notice hidden"></div>
          </div>
        </div>

        <!-- SUMMARY SUBMENU -->
        <div id="bf-view-summary" class="view hidden">
          <div class="sub-head">
            <button type="button" id="bf-back-summary" class="back-btn">‹ Конспект видео</button>
            <div class="head-actions">
              <button type="button" id="bf-sum-copy" class="mini-btn hidden" title="Скопировать в Markdown">MD</button>
              <button type="button" id="bf-sum-refresh" class="mini-btn hidden" title="Обновить конспект">↻</button>
            </div>
          </div>
          <div class="sub-body">
            <button type="button" id="bf-sum-gen" class="action-btn amber">Сделать конспект</button>
            <div id="bf-sum-err" class="notice err hidden"></div>
            <div id="bf-sum-loading" class="sum-loading hidden">
              <div class="shimmer w-85"></div>
              <div class="shimmer w-60"></div>
              <span class="loading-caption">Анализирую субтитры…</span>
            </div>
            <div id="bf-sum-result" class="fields-group hidden">
              <p id="bf-sum-tldr" class="tldr"></p>
              <div id="bf-sum-chapters" class="chapters"></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }
}
