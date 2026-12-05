import {
  formatSummaryMarkdown,
  formatTimestamp,
  formatTranscriptMarkdown,
} from '../lib/summary';
import type { MergedCue, VideoSummary } from '../types/captions';
import type { GenerateSummaryResponse, TabVideoStatus } from '../types/messages';
import type { ExtensionSettings } from '../types/settings';

type PanelTab = 'summary' | 'transcript';
type HostMode = 'sidebar' | 'drawer';

export interface SummaryPanelCallbacks {
  getSettings: () => ExtensionSettings;
  getStatus: () => TabVideoStatus;
  getCues: () => MergedCue[];
  getCurrentTimeSec: () => number;
  ensureTranscriptLoaded: () => Promise<MergedCue[]>;
  seekTo: (timeSec: number) => void;
  getCachedSummary: (
    videoId: string,
    settings: ExtensionSettings,
  ) => Promise<VideoSummary | null>;
  generateSummary: (forceRefresh: boolean) => Promise<GenerateSummaryResponse>;
}

const SIDEBAR_HOST_ID = 'babel-fish-sidebar-summary';
const DRAWER_HOST_ID = 'babel-fish-drawer-summary';

const FISH_SVG = `
<svg viewBox="0 0 24 24" fill="none" class="fish-svg" aria-hidden="true">
  <path d="M16.5 12c0 3-3.2 5.2-6.8 5.2-2.2 0-4.1-.8-5.3-2.1L2 16.5l1.2-4.5L2 7.5l2.4 1.4C5.6 7.6 7.5 6.8 9.7 6.8c3.6 0 6.8 2.2 6.8 5.2Z" fill="#f59e0b"/>
  <path d="M16.2 12l4.8-3.6v7.2L16.2 12Z" fill="#fbbf24"/>
  <circle cx="8.2" cy="11.2" r="1.2" fill="#18181b"/>
</svg>`;

const PANEL_CSS = `
:host {
  all: initial;
  display: block;
  font-family: "YouTube Noto", "Roboto", "Inter", system-ui, -apple-system, sans-serif;
}

* {
  box-sizing: border-box;
}

.hidden {
  display: none !important;
}

/* Sidebar card shell (matches YouTube Dark Mode + Claude warmth) */
.shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  border-radius: 12px;
  background: #18181b;
  border: 1px solid rgba(255, 255, 255, 0.11);
  color: #f4f4f5;
  font-size: 13px;
  line-height: 1.42;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

/* Frosted-glass Side Drawer shell (Fullscreen / Theater) */
.shell.drawer {
  position: absolute;
  top: 12px;
  right: 12px;
  bottom: 68px;
  width: 372px;
  max-width: calc(100% - 24px);
  border-radius: 14px;
  background: rgba(22, 22, 26, 0.84);
  backdrop-filter: blur(24px) saturate(165%);
  -webkit-backdrop-filter: blur(24px) saturate(165%);
  border: 1px solid rgba(255, 255, 255, 0.13);
  box-shadow: 0 16px 44px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  pointer-events: auto;
  opacity: 0;
  transform: translateX(14px);
  visibility: hidden;
  transition: opacity 150ms ease, transform 160ms ease, visibility 150ms;
}

.shell.drawer.open {
  opacity: 1;
  transform: translateX(0);
  visibility: visible;
}

/* Header bar */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease;
}

.shell.sidebar .header:hover {
  background: rgba(255, 255, 255, 0.04);
}

.shell.drawer .header {
  cursor: default;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.fish-svg {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
}

.brand-title {
  font-size: 13.5px;
  font-weight: 600;
  color: #f4f4f5;
  letter-spacing: -0.01em;
}

.brand-tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.15);
  color: #fcd34d;
  font-weight: 500;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.pill-cta {
  border: none;
  border-radius: 999px;
  padding: 5px 11px;
  background: rgba(245, 158, 11, 0.18);
  color: #fcd34d;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.pill-cta:hover {
  background: rgba(245, 158, 11, 0.28);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  min-width: 28px;
  padding: 0 7px;
  border: none;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.07);
  color: rgba(244, 244, 245, 0.85);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.icon-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.icon-btn svg {
  width: 15px;
  height: 15px;
}

/* Body */
.body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}

.shell.sidebar .body {
  max-height: 540px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

/* Segmented tabs (Claude/Glasp style) */
.tabs-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 8px 12px 6px;
}

.tab-btn {
  border: none;
  border-radius: 8px;
  padding: 6px 10px;
  background: rgba(255, 255, 255, 0.05);
  color: rgba(244, 244, 245, 0.65);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.tab-btn:hover {
  color: #f4f4f5;
  background: rgba(255, 255, 255, 0.09);
}

.tab-btn.active {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

/* Tab panels */
.tab-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px 12px 12px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
}

/* Empty & loading states */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 20px 12px;
}

.empty-desc {
  margin: 0;
  font-size: 12.5px;
  color: rgba(244, 244, 245, 0.65);
  max-width: 260px;
}

.primary-btn {
  border: none;
  border-radius: 10px;
  padding: 9px 16px;
  background: #f59e0b;
  color: #16130e;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, transform 80ms ease;
}

.primary-btn:hover {
  background: #fbbf24;
}

.primary-btn:active {
  transform: scale(0.98);
}

.notice-err {
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(248, 113, 113, 0.14);
  border: 1px solid rgba(248, 113, 113, 0.28);
  color: #fca5a5;
  font-size: 12px;
  word-break: break-word;
}

.loading-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
}

.shimmer {
  height: 11px;
  border-radius: 6px;
  background: linear-gradient(90deg, rgba(255,255,255,0.06) 25%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.06) 75%);
  background-size: 200% 100%;
  animation: bfPulse 1.3s ease-in-out infinite;
}

.w-90 { width: 90%; }
.w-75 { width: 75%; }
.w-60 { width: 60%; }

@keyframes bfPulse {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.loading-label {
  font-size: 11.5px;
  color: rgba(244, 244, 245, 0.58);
}

/* Summary sections */
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 5px;
}

.section-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: rgba(244, 244, 245, 0.52);
}

.model-pill {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.07);
  color: rgba(244, 244, 245, 0.6);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tldr-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.045);
  border-left: 2.5px solid #f59e0b;
  font-size: 13px;
  color: rgba(244, 244, 245, 0.92);
  line-height: 1.5;
}

.takeaways {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.takeaways li {
  position: relative;
  padding-left: 14px;
  font-size: 12.5px;
  color: rgba(244, 244, 245, 0.85);
  line-height: 1.44;
}

.takeaways li::before {
  content: "";
  position: absolute;
  left: 0;
  top: 7px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #f59e0b;
}

.chapters-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.chapter-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  width: 100%;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  color: #f4f4f5;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.chapter-row:hover {
  background: rgba(255, 255, 255, 0.09);
  border-color: rgba(255, 255, 255, 0.08);
}

.chapter-row.current {
  background: rgba(245, 158, 11, 0.11);
  border-color: rgba(245, 158, 11, 0.34);
}

.ts-pill {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.18);
  color: #fcd34d;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 600;
  margin-top: 1px;
}

.chapter-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.chapter-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #ffffff;
}

.chapter-bullet {
  font-size: 12px;
  color: rgba(244, 244, 245, 0.65);
  line-height: 1.38;
}

/* Transcript tab */
.tr-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  position: sticky;
  top: 0;
  background: inherit;
  padding-bottom: 4px;
  z-index: 2;
}

.search-input {
  flex: 1;
  min-width: 0;
  padding: 6.5px 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: #ffffff;
  font: inherit;
  font-size: 12px;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.search-input:focus {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(255, 255, 255, 0.1);
}

.lang-toggle {
  display: flex;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  padding: 2px;
  flex-shrink: 0;
}

.lang-opt {
  border: none;
  border-radius: 6px;
  padding: 4px 7px;
  background: transparent;
  color: rgba(244, 244, 245, 0.6);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.lang-opt.active {
  background: rgba(255, 255, 255, 0.16);
  color: #ffffff;
}

.tr-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.tr-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #f4f4f5;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 100ms ease, border-color 100ms ease;
}

.tr-row:hover {
  background: rgba(255, 255, 255, 0.07);
}

.tr-row.current {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.3);
}

.tr-text {
  font-size: 12.5px;
  line-height: 1.42;
  color: rgba(244, 244, 245, 0.9);
}

.tr-text.fallback {
  color: rgba(244, 244, 245, 0.52);
}

.tr-empty {
  text-align: center;
  padding: 18px 8px;
  font-size: 12px;
  color: rgba(244, 244, 245, 0.55);
}
`;

export class SummaryPanel {
  private callbacks: SummaryPanelCallbacks;

  private mode: HostMode = 'sidebar';
  private expanded = false;
  private drawerOpen = false;
  private activeTab: PanelTab = 'summary';
  private preferRussian = true;
  private searchQuery = '';

  private activeSummary: VideoSummary | null = null;
  private isGenerating = false;
  private errorMessage = '';
  private lastVideoId: string | null = null;
  private lastActiveChapterIdx = -1;
  private lastActiveCueId = -1;

  private sidebarHost: HTMLDivElement | null = null;
  private drawerHost: HTMLDivElement | null = null;
  private activeShadow: ShadowRoot | null = null;
  private playerEl: HTMLElement | null = null;

  private onFullscreenChange = () => {
    const inFullscreen = Boolean(document.fullscreenElement);
    if (inFullscreen && this.expanded && this.mode === 'sidebar') {
      this.switchToMode('drawer', true);
    } else if (!inFullscreen && this.mode === 'drawer' && !this.isTheaterMode()) {
      const wasOpen = this.drawerOpen;
      this.switchToMode('sidebar', wasOpen);
    }
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (this.mode === 'drawer' && this.drawerOpen && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.closeDrawer();
    }
  };

  constructor(callbacks: SummaryPanelCallbacks) {
    this.callbacks = callbacks;
  }

  mount(playerEl: HTMLElement): void {
    this.playerEl = playerEl;
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('keydown', this.onKeyDown, true);

    if (this.shouldUseDrawer()) {
      this.ensureDrawerMounted();
    } else {
      this.ensureSidebarMounted();
    }
  }

  ensureMounted(): void {
    if (!this.playerEl) return;
    if (this.mode === 'sidebar') {
      if (!this.sidebarHost || !document.contains(this.sidebarHost)) {
        this.ensureSidebarMounted();
      }
    } else if (this.mode === 'drawer') {
      if (!this.drawerHost || !this.playerEl.contains(this.drawerHost)) {
        this.ensureDrawerMounted();
      }
    }
  }

  unmount(): void {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('keydown', this.onKeyDown, true);
    this.sidebarHost?.remove();
    this.drawerHost?.remove();
    this.sidebarHost = null;
    this.drawerHost = null;
    this.activeShadow = null;
    this.playerEl = null;
    this.expanded = false;
    this.drawerOpen = false;
  }

  resetForNewVideo(videoId: string | null): void {
    if (videoId === this.lastVideoId) return;
    this.lastVideoId = videoId;
    this.activeSummary = null;
    this.isGenerating = false;
    this.errorMessage = '';
    this.searchQuery = '';
    this.lastActiveChapterIdx = -1;
    this.lastActiveCueId = -1;
    this.drawerOpen = false;
    this.expanded = false;

    if (videoId) {
      void this.probeCachedSummary(videoId);
    }
    this.render();
  }

  /**
   * Opens the Summary & Transcript workspace in the best place for the current YouTube layout:
   * - Default mode: expands the right-sidebar card above recommendations (zero video overlap).
   * - Theater / Fullscreen mode: slides open the frosted-glass Side Drawer on the right edge.
   */
  openWorkspace(tab: PanelTab = 'summary'): void {
    this.activeTab = tab;
    if (this.shouldUseDrawer()) {
      this.switchToMode('drawer', true);
    } else {
      this.switchToMode('sidebar', true);
      this.sidebarHost?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    if (tab === 'transcript' && this.callbacks.getCues().length === 0) {
      void this.callbacks.ensureTranscriptLoaded().then(() => this.renderTranscriptList());
    }
  }

  closeDrawer(): void {
    this.drawerOpen = false;
    this.activeShadow?.querySelector('.shell')?.classList.remove('open');
  }

  /** Called when cues or translations update */
  onTranscriptUpdated(): void {
    if (!this.activeShadow) return;
    this.updateTranscriptTabLabel();
    if (this.isWorkspaceVisible() && this.activeTab === 'transcript') {
      this.renderTranscriptList();
    }
  }

  /** Lightweight playback sync — highlights current chapter & transcript cue live */
  syncPlaybackTime(timeSec: number): void {
    if (!this.activeShadow || !this.isWorkspaceVisible()) return;

    if (this.activeTab === 'summary' && this.activeSummary?.chapters.length) {
      const chapters = this.activeSummary.chapters;
      let activeIdx = -1;
      for (let i = 0; i < chapters.length; i++) {
        if (timeSec >= chapters[i].timeSec) {
          activeIdx = i;
        } else {
          break;
        }
      }
      if (activeIdx !== this.lastActiveChapterIdx) {
        this.lastActiveChapterIdx = activeIdx;
        const rows = this.activeShadow.querySelectorAll<HTMLElement>('.chapter-row');
        rows.forEach((row, idx) => {
          row.classList.toggle('current', idx === activeIdx);
        });
      }
    }

    if (this.activeTab === 'transcript') {
      const timeMs = timeSec * 1000;
      const cues = this.callbacks.getCues();
      let activeId = -1;
      for (let i = 0; i < cues.length; i++) {
        if (timeMs >= cues[i].startMs && timeMs <= cues[i].endMs) {
          activeId = cues[i].id;
          break;
        }
      }
      if (activeId !== this.lastActiveCueId) {
        this.lastActiveCueId = activeId;
        const rows = this.activeShadow.querySelectorAll<HTMLElement>('.tr-row');
        rows.forEach((row) => {
          row.classList.toggle('current', Number(row.dataset.cueId) === activeId);
        });
      }
    }
  }

  private isTheaterMode(): boolean {
    const flexy = document.querySelector('ytd-watch-flexy');
    return Boolean(flexy?.hasAttribute('theater'));
  }

  private shouldUseDrawer(): boolean {
    if (document.fullscreenElement || this.isTheaterMode()) return true;
    const secondary = this.findSidebarContainer();
    if (!secondary) return true;
    const rect = secondary.getBoundingClientRect();
    // If YouTube collapsed the right sidebar below the video (narrow window), use Side Drawer
    return rect.width < 260;
  }

  private isWorkspaceVisible(): boolean {
    return this.mode === 'drawer' ? this.drawerOpen : this.expanded;
  }

  private findSidebarContainer(): HTMLElement | null {
    return (
      document.querySelector<HTMLElement>('#secondary-inner') ||
      document.querySelector<HTMLElement>('#secondary')
    );
  }

  private switchToMode(target: HostMode, open: boolean): void {
    this.mode = target;
    if (target === 'drawer') {
      this.drawerOpen = open;
      if (this.sidebarHost) this.sidebarHost.style.display = 'none';
      this.ensureDrawerMounted();
    } else {
      this.expanded = open;
      this.drawerOpen = false;
      if (this.drawerHost) {
        this.drawerHost.remove();
        this.drawerHost = null;
      }
      this.ensureSidebarMounted();
      if (this.sidebarHost) this.sidebarHost.style.display = 'block';
    }
    this.render();
  }

  private ensureSidebarMounted(): void {
    const container = this.findSidebarContainer();
    if (!container) {
      // Retry shortly if YouTube SPA hasn't rendered #secondary-inner yet
      setTimeout(() => {
        if (this.playerEl && this.mode === 'sidebar') {
          const retry = this.findSidebarContainer();
          if (retry && (!this.sidebarHost || !retry.contains(this.sidebarHost))) {
            this.ensureSidebarMounted();
          }
        }
      }, 600);
      return;
    }

    if (this.sidebarHost && container.contains(this.sidebarHost)) {
      this.activeShadow = this.sidebarHost.shadowRoot;
      this.mode = 'sidebar';
      return;
    }

    document.getElementById(SIDEBAR_HOST_ID)?.remove();
    const host = document.createElement('div');
    host.id = SIDEBAR_HOST_ID;
    host.style.cssText = 'display:block;width:100%;margin-bottom:14px;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${PANEL_CSS}</style>${this.buildMarkup('sidebar')}`;
    container.prepend(host);

    this.sidebarHost = host;
    this.activeShadow = shadow;
    this.mode = 'sidebar';
    this.bindEvents(shadow);
    this.render();
  }

  private ensureDrawerMounted(): void {
    if (!this.playerEl) return;
    if (this.drawerHost && this.playerEl.contains(this.drawerHost)) {
      this.activeShadow = this.drawerHost.shadowRoot;
      this.mode = 'drawer';
      this.render();
      return;
    }

    this.playerEl.querySelector(`#${DRAWER_HOST_ID}`)?.remove();
    const host = document.createElement('div');
    host.id = DRAWER_HOST_ID;
    host.style.cssText =
      'position:absolute;inset:0;z-index:66;pointer-events:none;overflow:hidden;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${PANEL_CSS}</style>${this.buildMarkup('drawer')}`;
    this.playerEl.appendChild(host);

    this.drawerHost = host;
    this.activeShadow = shadow;
    this.mode = 'drawer';
    this.bindEvents(shadow);
    this.render();
  }

  private async probeCachedSummary(videoId: string): Promise<void> {
    try {
      const cached = await this.callbacks.getCachedSummary(
        videoId,
        this.callbacks.getSettings(),
      );
      if (this.lastVideoId !== videoId) return;
      if (cached) {
        this.activeSummary = cached;
        this.render();
      }
    } catch {
      // Non-fatal
    }
  }

  private async triggerGenerate(forceRefresh: boolean): Promise<void> {
    if (this.isGenerating) return;
    this.isGenerating = true;
    this.errorMessage = '';
    this.activeTab = 'summary';
    if (this.mode === 'sidebar') this.expanded = true;
    if (this.mode === 'drawer') this.drawerOpen = true;
    this.render();

    try {
      const res = await this.callbacks.generateSummary(forceRefresh);
      if (!res.ok) {
        throw new Error(res.error);
      }
      this.activeSummary = res.summary;
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : 'Не удалось создать конспект.';
    } finally {
      this.isGenerating = false;
      this.render();
    }
  }

  private bindEvents(shadow: ShadowRoot): void {
    const shell = shadow.querySelector<HTMLElement>('.shell');
    if (shell) {
      for (const ev of [
        'click',
        'dblclick',
        'mousedown',
        'pointerdown',
        'keydown',
        'keyup',
        'keypress',
        'wheel',
      ]) {
        shell.addEventListener(ev, (e) => {
          if (ev === 'keydown' && (e as KeyboardEvent).key === 'Escape' && this.mode === 'drawer') {
            this.closeDrawer();
          }
          e.stopPropagation();
        });
      }
    }

    shadow.querySelector('#sp-header')?.addEventListener('click', () => {
      if (this.mode === 'sidebar') {
        this.expanded = !this.expanded;
        this.render();
        if (this.expanded && this.activeTab === 'transcript' && this.callbacks.getCues().length === 0) {
          void this.callbacks.ensureTranscriptLoaded().then(() => this.renderTranscriptList());
        }
      }
    });

    shadow.querySelector('#sp-quick-cta')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.activeSummary) {
        this.expanded = true;
        this.activeTab = 'summary';
        this.render();
      } else {
        void this.triggerGenerate(false);
      }
    });

    shadow.querySelector('#sp-btn-generate')?.addEventListener('click', () => {
      void this.triggerGenerate(false);
    });

    shadow.querySelector('#sp-btn-refresh')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.triggerGenerate(true);
    });

    shadow.querySelector('#sp-btn-copy')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const btn = shadow.querySelector<HTMLButtonElement>('#sp-btn-copy');
      const status = this.callbacks.getStatus();
      const title = status.videoTitle || 'YouTube';
      let md = '';
      if (this.activeTab === 'summary' && this.activeSummary) {
        md = formatSummaryMarkdown(this.activeSummary, title, location.href);
      } else {
        md = formatTranscriptMarkdown(
          this.callbacks.getCues(),
          title,
          location.href,
          this.preferRussian,
        );
      }
      if (!md) return;
      try {
        await navigator.clipboard.writeText(md);
        if (btn) {
          btn.textContent = '✓';
          setTimeout(() => {
            btn.textContent = 'MD';
          }, 1300);
        }
      } catch {
        // Ignore clipboard failure
      }
    });

    shadow.querySelector('#sp-btn-popout')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.switchToMode('drawer', true);
    });

    shadow.querySelector('#sp-btn-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.mode === 'drawer') {
        this.closeDrawer();
      } else {
        this.expanded = false;
        this.render();
      }
    });

    shadow.querySelector('#sp-tab-summary')?.addEventListener('click', () => {
      this.activeTab = 'summary';
      this.render();
    });

    shadow.querySelector('#sp-tab-transcript')?.addEventListener('click', () => {
      this.activeTab = 'transcript';
      this.render();
      if (this.callbacks.getCues().length === 0) {
        void this.callbacks.ensureTranscriptLoaded().then(() => this.renderTranscriptList());
      }
    });

    shadow.querySelector<HTMLInputElement>('#sp-search')?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderTranscriptList();
    });

    shadow.querySelector('#sp-lang-ru')?.addEventListener('click', () => {
      this.preferRussian = true;
      this.renderTranscriptControls();
      this.renderTranscriptList();
    });

    shadow.querySelector('#sp-lang-en')?.addEventListener('click', () => {
      this.preferRussian = false;
      this.renderTranscriptControls();
      this.renderTranscriptList();
    });

    shadow.querySelector('#sp-btn-locate')?.addEventListener('click', () => {
      const current = shadow.querySelector<HTMLElement>('.tr-row.current');
      current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  private render(): void {
    const s = this.activeShadow;
    if (!s) return;

    const shell = s.querySelector<HTMLElement>('.shell');
    const body = s.querySelector<HTMLElement>('#sp-body');
    const quickCta = s.querySelector<HTMLButtonElement>('#sp-quick-cta');
    const expandedActions = s.querySelector<HTMLElement>('#sp-expanded-actions');
    const btnRefresh = s.querySelector<HTMLButtonElement>('#sp-btn-refresh');
    const btnCopy = s.querySelector<HTMLButtonElement>('#sp-btn-copy');

    if (this.mode === 'drawer') {
      shell?.classList.toggle('open', this.drawerOpen);
      body?.classList.remove('hidden');
      quickCta?.classList.add('hidden');
      expandedActions?.classList.remove('hidden');
    } else {
      body?.classList.toggle('hidden', !this.expanded);
      quickCta?.classList.toggle('hidden', this.expanded);
      expandedActions?.classList.toggle('hidden', !this.expanded);
      if (quickCta) {
        quickCta.textContent = this.activeSummary ? 'Открыть' : 'Сделать конспект';
      }
    }

    // Tabs
    s.querySelector('#sp-tab-summary')?.classList.toggle('active', this.activeTab === 'summary');
    s.querySelector('#sp-tab-transcript')?.classList.toggle(
      'active',
      this.activeTab === 'transcript',
    );
    s.querySelector('#sp-pane-summary')?.classList.toggle('hidden', this.activeTab !== 'summary');
    s.querySelector('#sp-pane-transcript')?.classList.toggle(
      'hidden',
      this.activeTab !== 'transcript',
    );
    this.updateTranscriptTabLabel();

    const showSummaryActions = this.activeTab === 'summary' && Boolean(this.activeSummary);
    const showCopy =
      showSummaryActions ||
      (this.activeTab === 'transcript' && this.callbacks.getCues().length > 0);
    btnRefresh?.classList.toggle('hidden', !showSummaryActions);
    btnCopy?.classList.toggle('hidden', !showCopy);

    // Summary pane states
    const emptyEl = s.querySelector('#sp-sum-empty');
    const loadingEl = s.querySelector('#sp-sum-loading');
    const errEl = s.querySelector<HTMLElement>('#sp-sum-err');
    const resultEl = s.querySelector('#sp-sum-result');

    if (errEl) {
      errEl.textContent = this.errorMessage;
      errEl.classList.toggle('hidden', !this.errorMessage);
    }

    loadingEl?.classList.toggle('hidden', !this.isGenerating);
    emptyEl?.classList.toggle('hidden', this.isGenerating || Boolean(this.activeSummary));
    resultEl?.classList.toggle('hidden', this.isGenerating || !this.activeSummary);

    if (this.activeSummary && !this.isGenerating) {
      this.renderSummaryBody(this.activeSummary);
    }

    if (this.activeTab === 'transcript') {
      this.renderTranscriptControls();
      this.renderTranscriptList();
    }

    this.syncPlaybackTime(this.callbacks.getCurrentTimeSec());
  }

  private renderSummaryBody(summary: VideoSummary): void {
    const s = this.activeShadow;
    if (!s) return;

    const tldrEl = s.querySelector<HTMLElement>('#sp-tldr');
    if (tldrEl) {
      tldrEl.textContent = summary.tldr || 'Краткое содержание сформировано по главам.';
    }

    const modelEl = s.querySelector<HTMLElement>('#sp-model');
    if (modelEl) {
      modelEl.textContent = summary.model || summary.provider;
    }

    const takeawaysWrap = s.querySelector<HTMLElement>('#sp-takeaways-wrap');
    const takeawaysList = s.querySelector<HTMLUListElement>('#sp-takeaways');
    const points = summary.takeaways ?? [];
    if (takeawaysWrap && takeawaysList) {
      takeawaysWrap.classList.toggle('hidden', points.length === 0);
      takeawaysList.innerHTML = '';
      for (const pt of points) {
        const li = document.createElement('li');
        li.textContent = pt;
        takeawaysList.appendChild(li);
      }
    }

    const chaptersEl = s.querySelector<HTMLElement>('#sp-chapters');
    if (!chaptersEl) return;
    chaptersEl.innerHTML = '';
    this.lastActiveChapterIdx = -1;

    for (const ch of summary.chapters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chapter-row';
      btn.title = `Перейти к ${formatTimestamp(ch.timeSec)}`;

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

      btn.appendChild(pill);
      btn.appendChild(body);
      btn.addEventListener('click', () => {
        this.callbacks.seekTo(ch.timeSec);
      });
      chaptersEl.appendChild(btn);
    }
  }

  private updateTranscriptTabLabel(): void {
    const tab = this.activeShadow?.querySelector<HTMLButtonElement>('#sp-tab-transcript');
    if (!tab) return;
    const count = this.callbacks.getCues().length;
    tab.textContent = count > 0 ? `Транскрипт · ${count}` : 'Транскрипт';
  }

  private renderTranscriptControls(): void {
    const s = this.activeShadow;
    if (!s) return;
    s.querySelector('#sp-lang-ru')?.classList.toggle('active', this.preferRussian);
    s.querySelector('#sp-lang-en')?.classList.toggle('active', !this.preferRussian);
  }

  private renderTranscriptList(): void {
    const s = this.activeShadow;
    if (!s) return;
    const list = s.querySelector<HTMLElement>('#sp-tr-list');
    if (!list) return;

    const cues = this.callbacks.getCues();
    if (cues.length === 0) {
      list.innerHTML = `<div class="tr-empty">Загружаю субтитры ролика…</div>`;
      return;
    }

    const q = this.searchQuery.trim().toLowerCase();
    const filtered = q
      ? cues.filter(
          (c) =>
            c.text.toLowerCase().includes(q) ||
            (c.translatedText?.toLowerCase().includes(q) ?? false),
        )
      : cues;

    if (filtered.length === 0) {
      list.innerHTML = `<div class="tr-empty">Ничего не найдено по запросу «${this.searchQuery}»</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const cue of filtered) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'tr-row';
      row.dataset.cueId = String(cue.id);
      const sec = Math.floor(cue.startMs / 1000);

      const pill = document.createElement('span');
      pill.className = 'ts-pill';
      pill.textContent = formatTimestamp(sec);

      const span = document.createElement('span');
      const hasRu = Boolean(cue.translatedText?.trim());
      if (this.preferRussian && hasRu) {
        span.className = 'tr-text';
        span.textContent = cue.translatedText!.trim();
      } else {
        span.className = this.preferRussian ? 'tr-text fallback' : 'tr-text';
        span.textContent = cue.text;
      }

      row.appendChild(pill);
      row.appendChild(span);
      row.addEventListener('click', () => {
        this.callbacks.seekTo(cue.startMs / 1000);
      });
      frag.appendChild(row);
    }

    list.innerHTML = '';
    list.appendChild(frag);
    this.lastActiveCueId = -1;
    this.syncPlaybackTime(this.callbacks.getCurrentTimeSec());
  }

  private buildMarkup(mode: HostMode): string {
    const isDrawer = mode === 'drawer';
    return `
      <div class="shell ${mode}">
        <div id="sp-header" class="header">
          <div class="brand">
            ${FISH_SVG}
            <span class="brand-title">Babel Fish</span>
            <span class="brand-tag">Конспект</span>
          </div>
          <div class="header-actions">
            <button type="button" id="sp-quick-cta" class="pill-cta ${isDrawer ? 'hidden' : ''}">
              Сделать конспект
            </button>
            <div id="sp-expanded-actions" class="header-actions ${isDrawer ? '' : 'hidden'}">
              <button type="button" id="sp-btn-copy" class="icon-btn hidden" title="Копировать в Markdown">MD</button>
              <button type="button" id="sp-btn-refresh" class="icon-btn hidden" title="Пересоздать конспект">↻</button>
              ${
                isDrawer
                  ? ''
                  : `<button type="button" id="sp-btn-popout" class="icon-btn" title="Открыть боковой панелью">⤢</button>`
              }
              <button type="button" id="sp-btn-close" class="icon-btn" title="${isDrawer ? 'Закрыть' : 'Свернуть'}">
                ${isDrawer ? '✕' : '⌃'}
              </button>
            </div>
          </div>
        </div>

        <div id="sp-body" class="body ${isDrawer ? '' : 'hidden'}">
          <div class="tabs-bar">
            <button type="button" id="sp-tab-summary" class="tab-btn active">Конспект</button>
            <button type="button" id="sp-tab-transcript" class="tab-btn">Транскрипт</button>
          </div>

          <!-- SUMMARY PANE -->
          <div id="sp-pane-summary" class="tab-content">
            <div id="sp-sum-err" class="notice-err hidden"></div>

            <div id="sp-sum-empty" class="empty-state">
              <p class="empty-desc">
                Краткий итог, главные тезисы и кликабельные таймкоды на русском по субтитрам видео.
              </p>
              <button type="button" id="sp-btn-generate" class="primary-btn">
                Сделать конспект
              </button>
            </div>

            <div id="sp-sum-loading" class="loading-box hidden">
              <div class="shimmer w-90"></div>
              <div class="shimmer w-75"></div>
              <div class="shimmer w-60"></div>
              <span class="loading-label">Анализирую субтитры ролика…</span>
            </div>

            <div id="sp-sum-result" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
              <div>
                <div class="section-head">
                  <span class="section-title">Главное</span>
                  <span id="sp-model" class="model-pill"></span>
                </div>
                <div id="sp-tldr" class="tldr-card"></div>
              </div>

              <div id="sp-takeaways-wrap" class="hidden">
                <div class="section-head">
                  <span class="section-title">Ключевые тезисы</span>
                </div>
                <ul id="sp-takeaways" class="takeaways"></ul>
              </div>

              <div>
                <div class="section-head">
                  <span class="section-title">Таймкоды</span>
                </div>
                <div id="sp-chapters" class="chapters-list"></div>
              </div>
            </div>
          </div>

          <!-- TRANSCRIPT PANE -->
          <div id="sp-pane-transcript" class="tab-content hidden">
            <div class="tr-toolbar">
              <input type="search" id="sp-search" class="search-input" placeholder="Поиск по транскрипту…" />
              <div class="lang-toggle">
                <button type="button" id="sp-lang-ru" class="lang-opt active">RU</button>
                <button type="button" id="sp-lang-en" class="lang-opt">EN</button>
              </div>
              <button type="button" id="sp-btn-locate" class="icon-btn" title="К текущему моменту">⌖</button>
            </div>
            <div id="sp-tr-list" class="tr-list"></div>
          </div>
        </div>
      </div>
    `;
  }
}
