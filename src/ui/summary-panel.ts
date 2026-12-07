import { hexToRgba } from '../lib/color';
import { createSearchMatcher } from '../lib/search';
import {
  formatSummaryMarkdown,
  formatTimestamp,
  formatTranscriptMarkdown,
} from '../lib/summary';
import type { MergedCue, VideoSummary } from '../types/captions';
import type {
  GenerateSummaryResponse,
  OpenRouterChatResponse,
  OpenRouterModelsResponse,
  TabVideoStatus,
} from '../types/messages';
import {
  formatContextLength,
  modelBadgeStyle,
  modelMonogram,
  shortModelName,
} from '../lib/model-list';
import type { ExtensionSettings, SubtitleLang } from '../types/settings';
import { computeWordTimings, currentWordIndex, type WordTiming } from '../lib/word-timing';

interface LineModel {
  timings: WordTiming[];
  spans: HTMLElement[];
}

interface CueWordModel {
  en?: LineModel;
  ru?: LineModel;
}

type PanelTab = 'summary' | 'transcript' | 'chat';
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
  updateSettings: (patch: Partial<ExtensionSettings>) => Promise<ExtensionSettings>;
}

interface ChatViewMessage {
  id: number;
  role: 'user' | 'ai' | 'note';
  text: string;
  meta: string | null;
  time: number;
  pending?: boolean;
}

const CHAT_STOP_WORDS = new Set(
  (
    'the,and,for,are,was,were,that,this,with,you,your,have,has,not,but,all,can,will,just,like,what,when,how,why,from,they,them,then,than,это,как,что,так,все,для,при,без,про,или,его,её,они,она,оно,она,мне,того,тоже,еще,ещё,если,когда,чтобы,этот,этом,этой,этого,вот,тут,там,они,них,много,очень,можно,после,перед,через'
  ).split(','),
);

const SIDEBAR_HOST_ID = 'babel-fish-sidebar-summary';
export const DRAWER_HOST_ID = 'babel-fish-drawer-summary';

const PANEL_ICON_SVG = `
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="hdr-svg" aria-hidden="true">
  <path d="M12 3l1.5 4.2L17.7 8.7l-4.2 1.5L12 14.4l-1.5-4.2-4.2-1.5 4.2-1.5L12 3z"/>
  <path d="M5 19h14"/>
</svg>`;

const PANEL_CSS = `
:host {
  all: initial;
  display: block;
  font-family: "Roboto", "YouTube Noto", Arial, sans-serif;
}

* {
  box-sizing: border-box;
}

.hidden {
  display: none !important;
}

/* Native YouTube dark sidebar card (matches YouTube Chapters / Playlist / Transcript cards) */
.shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  border-radius: 12px;
  background: var(--pn-panel-bg, #0f0f0f);
  border: 1px solid rgba(255, 255, 255, 0.2);
  color: #f1f1f1;
  font-size: 13px;
  line-height: 1.4;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

/* Fullscreen / Theater console — flush with the right wall, borderless,
   translucent so the video tones bleed through (never flat black) */
.shell.drawer {
  position: absolute;
  top: 40px; /* slightly smaller than the bottom gap (seek bar / control cluster clearance) */
  right: 0;
  bottom: 76px; /* keep the seek bar and the native control cluster reachable */
  width: 400px;
  max-width: calc(100% - 16px);
  border-radius: 18px 0 0 18px; /* left (inner) corners rounded; right edge stays flush — slide-out menu attached to the wall */
  border: none;
  background: var(--pn-panel-bg, rgba(13, 13, 17, 0.88));
  backdrop-filter: blur(30px) saturate(1.28);
  -webkit-backdrop-filter: blur(30px) saturate(1.28);
  box-shadow: -12px 0 42px rgba(0, 0, 0, 0.35);
  pointer-events: auto;
  opacity: 1;
  transform: translateX(102%);
  visibility: hidden;
  transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), visibility 320ms;
  isolation: isolate;
  overflow: hidden;
  --bf-seam-a: rgba(146, 206, 255, 0.7);
  --bf-seam-b: rgba(226, 241, 255, 0.9);
}

/* Vertical seam light right where panel meets the video */
.shell.drawer::after {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: linear-gradient(
    180deg,
    transparent 6%,
    var(--bf-seam-a) 30%,
    var(--bf-seam-b) 50%,
    var(--bf-seam-a) 70%,
    transparent 94%
  );
  box-shadow: 0 0 13px 0 var(--bf-seam-a);
  opacity: 0.85;
  z-index: 3;
  pointer-events: none;
}

/* Barely-there scanline texture */
.shell.drawer::before {
  content: "";
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(
    0deg,
    transparent 0 3px,
    rgba(255, 255, 255, 0.02) 3px 4px
  );
  pointer-events: none;
  z-index: 1;
}

.shell.drawer > * {
  position: relative;
  z-index: 2;
}

.shell.drawer.open {
  transform: translateX(0);
  visibility: visible;
}

/* Header */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 10px 14px;
  cursor: pointer;
  user-select: none;
  transition: background-color 110ms ease;
}

.shell.sidebar .header:hover {
  background: rgba(255, 255, 255, 0.05);
}

.shell.drawer .header {
  cursor: default;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  padding: 12px 12px 10px 18px;
}

.shell.drawer .brand-title {
  color: #eceff4;
  font-size: 13px;
  letter-spacing: 0.02em;
}

.shell.drawer .icon-btn {
  color: #d5d5d5;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.hdr-svg {
  width: 18px;
  height: 18px;
  color: #f1f1f1;
  flex-shrink: 0;
}

.brand-title {
  font-size: 14px;
  font-weight: 500;
  color: #f1f1f1;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* YouTube native pill button */
.pill-cta {
  border: none;
  border-radius: 18px;
  padding: 6px 12px;
  background: rgba(255, 255, 255, 0.1);
  color: #f1f1f1;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.pill-cta:hover {
  background: rgba(255, 255, 255, 0.2);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  min-width: 30px;
  padding: 0 7px;
  border: none;
  border-radius: 18px;
  background: transparent;
  color: #f1f1f1;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.icon-btn:hover {
  background: rgba(255, 255, 255, 0.12);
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
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

/* Native YouTube chip tabs (identical to "Все видео | Из той же серии") */
.tabs-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px 8px;
  flex-shrink: 0;
}

.tab-btn {
  border: none;
  border-radius: 8px;
  padding: 6px 12px;
  background: rgba(255, 255, 255, 0.1);
  color: #f1f1f1;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.tab-btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.tab-btn.active {
  background: #f1f1f1;
  color: #0f0f0f;
}

/* Summary scrollable pane */
.pane-summary {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 6px 12px 14px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.24) transparent;
}

/* Transcript pane: non-scrolling toolbar + dedicated scroll list (ZERO overlap!) */
.pane-transcript {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.tr-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
}

.tr-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px 12px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.24) transparent;
}


/* Chat pane */
.pane-chat {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  position: relative;
}

/* Floating "Очистить чат" button */
.chat-clear-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 4;
  height: 26px;
  min-width: 26px;
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(13, 13, 17, 0.78);
  color: #9a9a9a;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease, opacity 120ms ease;
  opacity: 0.85;
}
.chat-clear-btn:hover { color: #ffb4a6; border-color: rgba(255, 120, 100, 0.45); background: rgba(45, 16, 12, 0.85); }
.chat-clear-btn:disabled { opacity: 0.35; cursor: default; }
.chat-clear-btn.confirming {
  color: #ffe1dc;
  border-color: rgba(248, 113, 113, 0.65);
  background: rgba(80, 24, 18, 0.9);
  opacity: 1;
}

/* Copy button on each bubble */
.chat-msg { position: relative; padding-right: 30px; }
.msg-copy {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 23px;
  height: 23px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  opacity: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 120ms ease, background-color 120ms ease;
}
.chat-msg:hover .msg-copy,
.msg-copy:focus-visible { opacity: 0.65; }
.msg-copy:hover { opacity: 1; background: rgba(255, 255, 255, 0.13); }
.msg-copy.copied { opacity: 1; color: #4ade80; background: rgba(74, 222, 128, 0.1); }

/* Send button morphs into a stop button while a request is in flight */
.send-btn .icon-stop { display: none; }
.send-btn.is-busy { background: #f87171; color: #2d0b0b; }
.send-btn.is-busy:hover { background: #fca5a5; }
.send-btn.is-busy .icon-stop { display: block; }
.send-btn.is-busy .icon-send { display: none; }


.chat-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: 10px 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.24) transparent;
}

.chat-empty {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 8px 6px;
  max-width: 320px;
}

.chat-empty-icon {
  width: 54px;
  height: 54px;
  color: #3ea6ff;
  opacity: 0.9;
}

.chat-empty-title {
  font-size: 15px;
  font-weight: 600;
  color: #f1f1f1;
}

.chat-empty-sub {
  font-size: 12px;
  color: #aaaaaa;
  line-height: 1.45;
}

.chat-chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 6px;
}

.chat-chip {
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #dcdcdc;
  border-radius: 14px;
  padding: 6px 12px;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.chat-chip:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.28);
}

.chat-messages {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chat-msg {
  max-width: 88%;
  padding: 8px 11px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

.chat-msg.user {
  align-self: flex-end;
  background: rgba(245, 158, 11, 0.2);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #ffe4ae;
  border-bottom-right-radius: 4px;
}

.chat-msg.ai {
  align-self: flex-start;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.09);
  color: #ececec;
  border-bottom-left-radius: 4px;
}

.chat-msg.note {
  align-self: flex-start;
  background: rgba(62, 166, 255, 0.1);
  border: 1px dashed rgba(62, 166, 255, 0.4);
  color: #a8d4ff;
  border-bottom-left-radius: 4px;
  font-size: 12px;
}

.msg-meta {
  display: block;
  font-size: 10.5px;
  color: #888888;
  margin-bottom: 3px;
}

.msg-body {
  display: block;
}

.msg-time {
  display: block;
  margin-top: 5px;
  font-size: 9.5px;
  line-height: 1.2;
  color: rgba(255, 255, 255, 0.38);
  font-variant-numeric: tabular-nums;
}

.chat-msg.user .msg-time {
  text-align: right;
  color: rgba(255, 228, 174, 0.45);
}

.chat-msg.note .msg-time {
  color: rgba(168, 212, 255, 0.45);
}

/* Composer */
.composer-wrap {
  position: relative;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  padding: 8px 10px 6px;
  flex-shrink: 0;
}

.composer {
  display: flex;
  align-items: flex-end;
  gap: 6px;
}

.model-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 8px 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  color: #e8e8e8;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;
  max-width: 118px;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.model-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.25);
}

.model-btn-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.model-chev {
  width: 14px;
  height: 14px;
  opacity: 0.7;
  flex-shrink: 0;
}

.model-logo {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #fff;
  flex-shrink: 0;
}

.model-logo--sm {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  font-size: 10px;
}

.chat-input {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  max-height: 132px;
  resize: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  color: #f1f1f1;
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
  padding: 9px 12px;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.chat-input:focus {
  border-color: #3ea6ff;
  background: rgba(255, 255, 255, 0.08);
}

.chat-input::placeholder {
  color: #7c7c7c;
}

.send-btn {
  width: 40px;
  height: 40px;
  border: none;
  border-radius: 12px;
  background: #f59e0b;
  color: #1a1305;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background-color 120ms ease, opacity 120ms ease;
}

.send-btn svg {
  width: 18px;
  height: 18px;
}

.send-btn:hover:not(:disabled) {
  background: #fbbf24;
}

.send-btn:disabled {
  background: rgba(255, 255, 255, 0.1);
  color: #6b6b6b;
  cursor: default;
}

/* Model picker popover */
.model-pop {
  position: absolute;
  left: 10px;
  bottom: calc(100% + 4px);
  width: 272px;
  max-width: calc(100% - 20px);
  background: #15151b;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 12px;
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.5);
  padding: 6px;
  z-index: 5;
  transform-origin: bottom left;
  transition: opacity 120ms ease, transform 120ms ease, visibility 120ms;
}

.model-pop.hidden {
  display: none !important;
}

.model-pop-head {
  padding: 6px 10px 8px;
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #888888;
}

.model-pop-foot {
  padding: 8px 10px 4px;
  font-size: 10.5px;
  color: #6f6f6f;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  margin-top: 4px;
}

.model-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: #e8e8e8;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.model-item:hover {
  background: rgba(255, 255, 255, 0.06);
}

.model-item .model-logo {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  font-size: 12px;
}

.model-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.model-name {
  font-size: 13px;
  font-weight: 600;
}

.model-sub {
  font-size: 10.5px;
  color: #8a8a8a;
  line-height: 1.35;
}

.model-check {
  margin-left: auto;
  color: #f59e0b;
  font-size: 14px;
  visibility: hidden;
  flex-shrink: 0;
}

.model-item.active .model-check {
  visibility: visible;
}

.model-item.active {
  border-color: rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.06);
}


/* Model picker popover — dynamic free-model list (OpenRouter) */
.model-list {
  max-height: 252px;
  overflow-y: auto;
  margin: 2px -2px 0;
  padding: 0 2px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.model-list::-webkit-scrollbar { width: 8px; }
.model-list::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 4px; }
.model-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.model-pop-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.model-refresh {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #9a9a9a;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 110ms ease, color 110ms ease;
}
.model-refresh:hover { background: rgba(255, 255, 255, 0.08); color: #ffffff; }
.model-refresh.spinning svg { animation: orspin 0.9s linear infinite; }
@keyframes orspin { to { transform: rotate(360deg); } }
.model-empty {
  padding: 16px 12px;
  font-size: 11.5px;
  color: #8a8a8a;
  text-align: center;
  line-height: 1.5;
}
.model-id {
  font-size: 9.5px;
  color: #6f6f6f;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-ctx {
  flex-shrink: 0;
  font-size: 9.5px;
  color: #8ab4ff;
  background: rgba(62, 166, 255, 0.12);
  border-radius: 999px;
  padding: 2px 7px;
  font-variant-numeric: tabular-nums;
}
.model-item.active .model-ctx { background: rgba(245, 158, 11, 0.18); color: #ffd58a; }
.model-foot-link {
  background: none;
  border: none;
  padding: 0;
  color: #3ea6ff;
  font: inherit;
  font-size: inherit;
  cursor: pointer;
}
.model-foot-link:hover { text-decoration: underline; }
.model-pop-foot.warn { color: #ffb4a6; }
.chat-msg.pending { opacity: 0.65; }

/* Empty & loading states */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
  padding: 20px 10px;
}

.empty-desc {
  margin: 0;
  font-size: 13px;
  color: #aaaaaa;
  max-width: 260px;
}

.primary-btn {
  border: none;
  border-radius: 18px;
  padding: 8px 16px;
  background: #f1f1f1;
  color: #0f0f0f;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease;
}

.primary-btn:hover {
  background: #d9d9d9;
}

.notice-err {
  padding: 9px 11px;
  border-radius: 8px;
  background: rgba(255, 78, 69, 0.16);
  color: #ff8a80;
  font-size: 12.5px;
  word-break: break-word;
}

.loading-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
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
  font-size: 12px;
  color: #aaaaaa;
}

/* Summary typography (YouTube Dark native) */
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}

.section-title {
  font-size: 12px;
  font-weight: 500;
  color: #aaaaaa;
}

.model-pill {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #aaaaaa;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tldr-card {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  font-size: 13px;
  color: #f1f1f1;
  line-height: 1.48;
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
  font-size: 13px;
  color: #e4e4e4;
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
  background: #3ea6ff;
}

.chapters-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.chapter-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #f1f1f1;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 110ms ease, border-color 110ms ease;
}

.chapter-row:hover {
  background: rgba(255, 255, 255, 0.08);
}

.chapter-row.current {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(62, 166, 255, 0.4);
}

/* Native YouTube blue timestamp pill */
.ts-pill {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--pn-ts-bg, rgba(62, 166, 255, 0.18));
  color: var(--pn-ts-text, #3ea6ff);
  font-family: "Roboto", ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  margin-top: 1px;
}

.chapter-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.chapter-title {
  font-size: 13px;
  font-weight: 500;
  color: #f1f1f1;
}

.chapter-bullet {
  font-size: 12px;
  color: #aaaaaa;
  line-height: 1.38;
}

/* Transcript search & controls */
.search-input {
  flex: 1;
  min-width: 0;
  padding: 7px 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.06);
  color: #f1f1f1;
  font: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.search-input:focus {
  border-color: #3ea6ff;
  background: rgba(255, 255, 255, 0.1);
}

.lang-toggle {
  display: flex;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.1);
  padding: 2px;
  flex-shrink: 0;
}

.lang-opt {
  border: none;
  border-radius: 6px;
  padding: 4px 8px;
  background: transparent;
  color: #aaaaaa;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.lang-opt.active {
  background: #f1f1f1;
  color: #0f0f0f;
}

.tr-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #f1f1f1;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 100ms ease, border-color 100ms ease;
}

.tr-row:hover {
  background: rgba(255, 255, 255, 0.08);
}

.tr-row.current {
  background: rgba(255, 255, 255, 0.11);
  border-color: rgba(62, 166, 255, 0.35);
}

.tr-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.tr-line {
  font-size: 13px;
  line-height: 1.42;
  color: var(--pn-ru, #f1f1f1);
  overflow-wrap: anywhere;
}

.tr-line.tr-en {
  color: var(--pn-en, #a9a9a9);
  font-size: 11.5px;
  line-height: 1.4;
}

.tr-line.tr-ru {
  color: var(--pn-ru, #f1f1f1);
}

.tr-line.fallback {
  color: #888888;
  font-style: italic;
}

.tr-line .w {
  border-radius: 3px;
  transition: color 90ms ease, background-color 90ms ease;
}

.tr-line.tr-en .w-cur {
  background: color-mix(in srgb, var(--wh-en, #ffd54f) 30%, transparent);
  color: var(--wh-en, #ffd54f);
}

.tr-line.tr-ru .w-cur {
  background: color-mix(in srgb, var(--wh-ru, #ffd54f) 30%, transparent);
  color: var(--wh-ru, #ffd54f);
}

.tr-empty {
  text-align: center;
  padding: 20px 8px;
  font-size: 12.5px;
  color: #aaaaaa;
}
`;

export class SummaryPanel {
  private callbacks: SummaryPanelCallbacks;

  private mode: HostMode = 'sidebar';
  private expanded = true;
  private drawerOpen = false;
  private activeTab: PanelTab = 'summary';
  private searchQuery = '';
  private wordModels = new Map<number, CueWordModel>();
  private lastWordCueId = -1;
  private lastWordIdx: Record<'en' | 'ru', number> = { en: -1, ru: -1 };

  private activeSummary: VideoSummary | null = null;
  private isGenerating = false;
  private lastUserTranscriptScroll = 0;
  private static readonly TRANSCRIPT_AUTOSCROLL_GRACE_MS = 3500;
  private errorMessage = '';
  private lastVideoId: string | null = null;
  private lastActiveChapterIdx = -1;
  private lastActiveCueId = -1;

  private getLangMode(): SubtitleLang {
    return this.callbacks.getSettings().subtitleLang;
  }

  /** Push the per-language highlight colors into the shadow tree (custom properties pierce it) */
  private applyHighlightColors(): void {
    const s = this.callbacks.getSettings();
    for (const host of [this.sidebarHost, this.drawerHost]) {
      host?.style.setProperty('--wh-en', s.enHighlightColor);
      host?.style.setProperty('--wh-ru', s.ruHighlightColor);
    }
  }

  /** Push the panel window colors (background, transcript text, timestamp pill) into the shadow tree */
  private applyPanelColors(): void {
    const s = this.callbacks.getSettings();
    const panelBg = hexToRgba(s.panelBgColor, s.panelBgOpacity);
    const tsBg = hexToRgba(s.tsPillBgColor, 0.2);
    for (const host of [this.sidebarHost, this.drawerHost]) {
      if (!host) continue;
      host.style.setProperty('--pn-panel-bg', panelBg);
      host.style.setProperty('--pn-ru', s.panelRuTextColor);
      host.style.setProperty('--pn-en', s.panelEnTextColor);
      host.style.setProperty('--pn-ts-text', s.tsTextColor);
      host.style.setProperty('--pn-ts-bg', tsBg);
    }
  }

  private buildWordLine(
    text: string,
    cue: MergedCue,
    line: 'en' | 'ru',
    isFallback = false,
  ): { el: HTMLElement } & LineModel {
    const clean = text.trim();
    const el = document.createElement('span');
    el.className = `tr-line tr-${line}${isFallback ? ' fallback' : ''}`;
    const timings = computeWordTimings(clean, cue.startMs, cue.endMs);
    const spans: HTMLElement[] = [];
    const words = clean.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      const w = document.createElement('span');
      w.className = 'w';
      w.textContent = words[i];
      el.appendChild(w);
      if (i < words.length - 1) {
        el.appendChild(document.createTextNode(' '));
      }
      spans.push(w);
    }
    return { el, timings, spans };
  }

  private sidebarHost: HTMLDivElement | null = null;
  private drawerHost: HTMLDivElement | null = null;
  private activeShadow: ShadowRoot | null = null;
  private playerEl: HTMLElement | null = null;

  private onFullscreenChange = () => {
    const inFullscreen = Boolean(document.fullscreenElement);
    if (inFullscreen && this.expanded && this.mode === 'sidebar') {
      // Mount the fullscreen drawer, but keep it CLOSED — it opens only via the edge tab
      this.switchToMode('drawer', false);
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

    if (document.fullscreenElement || this.isTheaterMode()) {
      this.ensureDrawerMounted();
    } else {
      this.ensureSidebarMounted();
    }
  }

  ensureMounted(): void {
    if (!this.playerEl) return;

    const inDefaultWithSidebar =
      !document.fullscreenElement &&
      !this.isTheaterMode() &&
      this.hasVisibleSidebar();

    if (inDefaultWithSidebar) {
      if (this.mode !== 'sidebar' || !this.sidebarHost || !document.contains(this.sidebarHost)) {
        this.switchToMode('sidebar', this.expanded);
      } else if (this.sidebarHost.style.display === 'none') {
        this.sidebarHost.style.display = 'block';
      }
      return;
    }

    if (this.mode === 'drawer') {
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
    this.expanded = true;
    this.abortActiveChat(false);
    this.resetChatState();
    this.chatVideoId = videoId;
    this.restoreChat();

    if (videoId) {
      void this.probeCachedSummary(videoId);
    }
    this.render();
    this.paintChat();
  }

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

  /** Toggles the right-edge (fullscreen) drawer; used by the wall pull tab. */
  toggleEdgeDrawer(): void {
    if (this.mode === 'drawer' && this.drawerOpen) {
      this.closeDrawer();
      return;
    }
    this.switchToMode('drawer', true);
  }

  isEdgeDrawerOpen(): boolean {
    return this.mode === 'drawer' && this.drawerOpen;
  }

  onTranscriptUpdated(): void {
    if (!this.activeShadow) return;
    this.updateTranscriptTabLabel();
    if (this.isWorkspaceVisible() && this.activeTab === 'transcript') {
      this.renderTranscriptList();
    }
  }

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
      let activeCue: MergedCue | null = null;
      for (let i = 0; i < cues.length; i++) {
        if (timeMs >= cues[i].startMs && timeMs <= cues[i].endMs) {
          activeId = cues[i].id;
          activeCue = cues[i];
          break;
        }
      }
      this.updateWordHighlight(activeCue, timeMs);
      if (activeId !== this.lastActiveCueId) {
        this.lastActiveCueId = activeId;
        const rows = this.activeShadow.querySelectorAll<HTMLElement>('.tr-row');
        rows.forEach((row) => {
          row.classList.toggle('current', Number(row.dataset.cueId) === activeId);
        });
        // Auto-follow playback: keep the active row centered, unless the user
        // scrolled the list manually very recently or is searching.
        if (
          activeId >= 0 &&
          !this.searchQuery.trim() &&
          Date.now() - this.lastUserTranscriptScroll >
            SummaryPanel.TRANSCRIPT_AUTOSCROLL_GRACE_MS
        ) {
          const list = this.activeShadow.querySelector<HTMLElement>('#sp-tr-list');
          const current = list?.querySelector<HTMLElement>('.tr-row.current');
          if (list && current) {
            const target =
              current.getBoundingClientRect().top -
              list.getBoundingClientRect().top +
              list.scrollTop -
              list.clientHeight * 0.38;
            list.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
          }
        }
      }
    }
  }

  private updateWordHighlight(cue: MergedCue | null, timeMs: number): void {
    if (!cue) {
      if (this.lastWordCueId !== -1) {
        this.clearWordHighlight(this.lastWordCueId);
        this.lastWordCueId = -1;
        this.lastWordIdx = { en: -1, ru: -1 };
      }
      return;
    }
    if (this.lastWordCueId !== cue.id) {
      this.clearWordHighlight(this.lastWordCueId);
      this.lastWordCueId = cue.id;
      this.lastWordIdx = { en: -1, ru: -1 };
    }
    const model = this.wordModels.get(cue.id);
    if (!model) return;
    const mode = this.callbacks.getSettings().wordHighlight;
    for (const line of ['en', 'ru'] as const) {
      const m = model[line];
      const prevIdx = this.lastWordIdx[line];
      const enabled = mode === 'both' || mode === line;
      if (!m || !enabled) {
        // Not highlighted in this mode: make sure no stale highlight lingers
        if (m && prevIdx >= 0) {
          m.spans.forEach((s) => s.classList.remove('w-cur'));
        }
        this.lastWordIdx[line] = -1;
        continue;
      }
      const idx = currentWordIndex(m.timings, timeMs);
      if (idx === prevIdx) continue;
      if (prevIdx >= 0) m.spans[prevIdx]?.classList.remove('w-cur');
      if (idx >= 0) m.spans[idx]?.classList.add('w-cur');
      this.lastWordIdx[line] = idx;
    }
  }

  private clearWordHighlight(cueId: number): void {
    if (cueId < 0) return;
    const model = this.wordModels.get(cueId);
    if (!model) return;
    model.en?.spans.forEach((s) => s.classList.remove('w-cur'));
    model.ru?.spans.forEach((s) => s.classList.remove('w-cur'));
  }

  /** Called by the content script when settings change outside the panel (e.g. drag reset) */
  onExternalSettingsChanged(): void {
    this.applyHighlightColors();
    this.applyPanelColors();
    this.syncChatChrome();
    if (this.activeTab === 'transcript' && this.isWorkspaceVisible()) {
      this.renderTranscriptControls();
      this.renderTranscriptList();
    }
  }

  // ---------- Chat (OpenRouter) ----------
  /** In-memory conversation for the current video (reset on video change) */
  private chatHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  /** View-state message list — single source of truth rendered into both panel roots */
  private chatMessages: ChatViewMessage[] = [];
  private chatSeq = 0;
  private chatBusy = false;
  private chatVideoId: string | null = null;
  private modelListBusy = false;
  private modelListError: string | null = null;
  /** requestKey of the in-flight chat request (for cancel) */
  private activeChatKey: string | null = null;
  /** id of the pending bubble that belongs to the in-flight request */
  private chatPendingId: number | null = null;
  private chatClearConfirmTimer: number | null = null;

  private chatConfig() {
    return this.callbacks.getSettings().openrouter;
  }

  private chatModelLabel(): string {
    const cfg = this.chatConfig();
    if (!cfg.model.trim()) return 'Модель не выбрана';
    const cached = cfg.models.find((m) => m.id === cfg.model);
    return shortModelName(cfg.model, cached?.name);
  }

  private isModelPopOpen(): boolean {
    return Boolean(this.activeShadow?.querySelector('#sp-model-pop'));
  }

  private setModelPop(open: boolean): void {
    const pop = this.activeShadow?.querySelector<HTMLElement>('#sp-model-pop');
    const btn = this.activeShadow?.querySelector<HTMLButtonElement>('#sp-model-btn');
    if (!pop || !btn) return;
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
  }

  private toggleModelPop(): void {
    const isOpen = !this.activeShadow?.querySelector('#sp-model-pop')?.classList.contains('hidden');
    this.setModelPop(!isOpen);
  }

  /** Re-render the popover model list + status foot (kept cheap: ~30 rows) */
  private renderModelList(): void {
    const s = this.activeShadow;
    const list = s?.querySelector<HTMLElement>('#sp-model-list');
    const foot = s?.querySelector<HTMLElement>('#sp-model-foot');
    if (!s || !list || !foot) return;
    const cfg = this.chatConfig();

    list.textContent = '';
    if (this.modelListBusy) {
      const row = document.createElement('div');
      row.className = 'model-empty';
      row.textContent = 'Загружаю список бесплатных моделей…';
      list.appendChild(row);
    } else if (cfg.models.length === 0) {
      const row = document.createElement('div');
      row.className = 'model-empty';
      row.textContent = cfg.apiKey.trim()
        ? 'Список пуст — нажмите «обновить» справа вверху.'
        : 'Ключ не задан. Откройте настройки расширения и вставьте ключ OpenRouter.';
      list.appendChild(row);
    } else {
      for (const model of cfg.models) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'model-item' + (model.id === cfg.model ? ' active' : '');
        btn.dataset.model = model.id;
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(model.id === cfg.model));
        btn.title = model.id;

        const badge = document.createElement('span');
        badge.className = 'model-logo';
        badge.style.cssText = modelBadgeStyle(model.id);
        badge.setAttribute('aria-hidden', 'true');
        const badgeText = document.createElement('span');
        badgeText.textContent = modelMonogram(model.id);
        badge.appendChild(badgeText);

        const meta = document.createElement('span');
        meta.className = 'model-meta';
        const name = document.createElement('span');
        name.className = 'model-name';
        name.textContent = shortModelName(model.id, model.name);
        const id = document.createElement('span');
        id.className = 'model-id';
        id.textContent = model.id.replace(/:free$/i, ' :free');
        meta.append(name, id);

        const ctx = document.createElement('span');
        ctx.className = 'model-ctx';
        ctx.textContent = formatContextLength(model.contextLength);

        const check = document.createElement('span');
        check.className = 'model-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = '✓';

        btn.append(badge, meta, ctx, check);
        btn.addEventListener('click', () => {
          void this.callbacks
            .updateSettings({ openrouter: { ...this.chatConfig(), model: model.id } })
            .then(() => this.setModelPop(false));
        });
        list.appendChild(btn);
      }
    }

    // Foot = status line
    foot.classList.toggle('warn', Boolean(this.modelListError));
    if (this.modelListBusy) {
      foot.textContent = 'Обновление списка…';
    } else if (this.modelListError) {
      foot.textContent = `Не удалось обновить: ${this.modelListError}`;
    } else if (!cfg.apiKey.trim()) {
      foot.innerHTML = '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'model-foot-link';
      btn.id = 'sp-open-options';
      btn.textContent = 'Открыть настройки Babel Fish →';
      foot.appendChild(btn);
    } else if (cfg.modelsFetchedAt) {
      const d = new Date(cfg.modelsFetchedAt);
      const sameDay = d.toDateString() === new Date().toDateString();
      const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      const when = sameDay
        ? `сегодня, ${time}`
        : `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${time}`;
      foot.textContent = `Обновлено: ${when} · ${cfg.models.length} моделей`;
    } else {
      foot.textContent = 'Список не загружен — нажмите «обновить» справа вверху.';
    }

    const refreshBtn = s.querySelector<HTMLButtonElement>('#sp-model-refresh');
    refreshBtn?.classList.toggle('spinning', this.modelListBusy);
    refreshBtn?.toggleAttribute('disabled', this.modelListBusy);
  }

  /** Reflect the current chat model selection in the composer chrome */
  private syncChatChrome(): void {
    const s = this.activeShadow;
    if (!s) return;
    const label = this.chatModelLabel();
    const cfg = this.chatConfig();
    const nameEl = s.querySelector<HTMLElement>('#sp-model-name');
    if (nameEl) {
      nameEl.textContent = label;
      nameEl.title = cfg.model || '';
    }
    const emptyModel = s.querySelector<HTMLElement>('#sp-chat-empty-model');
    if (emptyModel) emptyModel.textContent = label;
    const logo = s.querySelector<HTMLElement>('#sp-model-logo');
    if (logo) {
      logo.style.cssText = modelBadgeStyle(cfg.model || 'ai');
      const span = logo.querySelector('span');
      if (span) span.textContent = cfg.model ? modelMonogram(cfg.model) : 'AI';
    }
    this.renderModelList();
  }

  private async refreshModelList(): Promise<void> {
    if (this.modelListBusy) return;
    this.modelListBusy = true;
    this.modelListError = null;
    this.renderModelList();
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'OPENROUTER_LIST_MODELS',
      })) as OpenRouterModelsResponse | undefined;
      if (!res?.ok) {
        this.modelListError = res?.error ?? 'неизвестная ошибка';
        return;
      }
      const cfg = this.chatConfig();
      const keep = res.models.some((m) => m.id === cfg.model)
        ? cfg.model
        : (res.models[0]?.id ?? '');
      await this.callbacks.updateSettings({
        openrouter: {
          ...cfg,
          models: res.models,
          modelsFetchedAt: Date.now(),
          model: keep,
        },
      });
    } catch (err) {
      this.modelListError = err instanceof Error ? err.message : 'не удалось связаться с background';
    } finally {
      this.modelListBusy = false;
      this.renderModelList();
    }
  }

  /** One source of truth for the send/stop button state in a given root */
  private syncSendButton(root: ShadowRoot | null): void {
    if (!root) return;
    const input = root.querySelector<HTMLTextAreaElement>('#sp-chat-input');
    const send = root.querySelector<HTMLButtonElement>('#sp-chat-send');
    if (!input || !send) return;
    send.classList.toggle('is-busy', this.chatBusy);
    send.disabled = !this.chatBusy && input.value.trim().length === 0;
    const title = this.chatBusy ? 'Остановить запрос' : 'Отправить (Enter)';
    send.title = title;
    send.setAttribute('aria-label', this.chatBusy ? 'Остановить запрос' : 'Отправить');
  }

  /** Enable/disable the floating "Очистить чат" button depending on content */
  private syncClearButton(root: ShadowRoot | null): void {
    if (!root) return;
    const btn = root.querySelector<HTMLButtonElement>('#sp-chat-clear');
    if (!btn) return;
    if (btn.classList.contains('confirming')) return; // let the confirm state finish
    btn.disabled = this.chatMessages.length === 0 && !this.chatBusy;
  }

  private onChatInput(): void {
    const s = this.activeShadow;
    if (!s) return;
    const input = s.querySelector<HTMLTextAreaElement>('#sp-chat-input');
    if (!input) return;
    // Auto-grow up to ~132px
    input.style.height = 'auto';
    input.style.height = `${Math.min(132, Math.max(40, input.scrollHeight))}px`;
    this.syncSendButton(s);
  }

  /** HH:MM timestamp rendered under every bubble */
  private formatMsgTime(ts: number): string {
    return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }

  private buildChatBubble(msg: ChatViewMessage): HTMLElement {
    const bubble = document.createElement('div');
    bubble.className = `chat-msg ${msg.role}${msg.pending ? ' pending' : ''}`;
    bubble.dataset.msgId = String(msg.id);
    if (msg.meta) {
      const meta = document.createElement('span');
      meta.className = 'msg-meta';
      meta.textContent = msg.meta;
      bubble.appendChild(meta);
    }
    const body = document.createElement('span');
    body.className = 'msg-body';
    body.textContent = msg.text;
    bubble.appendChild(body);
    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = this.formatMsgTime(msg.time);
    bubble.appendChild(time);

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'msg-copy';
    copy.title = 'Копировать сообщение';
    copy.setAttribute('aria-label', 'Копировать сообщение');
    copy.innerHTML =
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
    bubble.appendChild(copy);
    return bubble;
  }

  /** Repaint the chat pane in one specific root from the shared message list */
  private paintChatIn(root: ShadowRoot | null): void {
    if (!root) return;
    const list = root.querySelector<HTMLElement>('#sp-chat-messages');
    if (!list) return;
    list.textContent = '';
    for (const msg of this.chatMessages) {
      list.appendChild(this.buildChatBubble(msg));
    }
    root
      .querySelector<HTMLElement>('#sp-chat-empty')
      ?.classList.toggle('hidden', this.chatMessages.length > 0);
    this.syncSendButton(root);
    this.syncClearButton(root);
    const scroll = root.querySelector<HTMLElement>('#sp-chat-scroll');
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  /**
   * Repaint every mounted panel root (sidebar host + fullscreen drawer host) so the
   * chat looks and behaves identically in both layouts.
   */
  private paintChat(): void {
    if (this.sidebarHost?.isConnected) {
      this.paintChatIn(this.sidebarHost.shadowRoot);
    }
    if (this.drawerHost?.isConnected) {
      this.paintChatIn(this.drawerHost.shadowRoot);
    }
  }

  /** Append a message to the shared list and repaint all mounted roots */
  private pushChatMessage(
    role: 'user' | 'ai' | 'note',
    text: string,
    meta: string | null = null,
    pending = false,
  ): number {
    this.chatMessages.push({ id: ++this.chatSeq, role, text, meta, time: Date.now(), pending });
    if (this.chatMessages.length > 100) {
      this.chatMessages.splice(0, this.chatMessages.length - 100);
    }
    this.persistChat();
    this.paintChat();
    return this.chatSeq;
  }

  /** Patch a pending message (resolved / failed) in the shared list and repaint */
  private updateChatMessage(id: number, patch: Partial<Omit<ChatViewMessage, 'id'>>): void {
    const msg = this.chatMessages.find((m) => m.id === id);
    if (!msg) return;
    Object.assign(msg, patch);
    this.persistChat();
    this.paintChat();
  }

  /** Drop the whole conversation (new video) */
  private resetChatState(): void {
    this.chatHistory = [];
    this.chatMessages = [];
    this.chatBusy = false;
    this.activeChatKey = null;
    this.chatPendingId = null;
  }

  private chatStorageKey(videoId: string | null): string {
    return `babel-fish-chat:${videoId ?? 'none'}`;
  }

  /** Persist the conversation for this video so fullscreen remounts/reloads don't wipe it */
  private persistChat(): void {
    if (!this.chatVideoId) return;
    try {
      const payload = {
        history: this.chatHistory.slice(-20),
        messages: this.chatMessages
          .filter((m) => !m.pending)
          .slice(-50)
          .map((m) => ({ ...m, text: m.text.slice(0, 4000) })),
      };
      sessionStorage.setItem(this.chatStorageKey(this.chatVideoId), JSON.stringify(payload));
    } catch {
      // sessionStorage unavailable (quota / private mode) — non-fatal
    }
  }

  /** Restore a previously persisted conversation for the current video */
  private restoreChat(): void {
    if (!this.chatVideoId) return;
    try {
      const raw = sessionStorage.getItem(this.chatStorageKey(this.chatVideoId));
      if (!raw) return;
      const data = JSON.parse(raw) as {
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        messages?: ChatViewMessage[];
      };
      if (Array.isArray(data?.messages)) {
        this.chatMessages = data.messages
          .filter(
            (m) =>
              m &&
              typeof m.id === 'number' &&
              typeof m.text === 'string' &&
              (m.role === 'user' || m.role === 'ai' || m.role === 'note'),
          )
          .map((m) => ({ ...m, pending: false }));
        this.chatSeq = this.chatMessages.reduce((max, m) => Math.max(max, m.id), 0);
      }
      if (Array.isArray(data?.history)) {
        this.chatHistory = data.history.filter(
          (h) =>
            h &&
            (h.role === 'user' || h.role === 'assistant') &&
            typeof h.content === 'string',
        );
      }
    } catch {
      // corrupted payload — start fresh
    }
  }

  private removePersistedChat(): void {
    if (!this.chatVideoId) return;
    try {
      sessionStorage.removeItem(this.chatStorageKey(this.chatVideoId));
    } catch {
      // non-fatal
    }
  }

  /** Abort the in-flight chat request (if any); optionally mark the bubble as cancelled */
  private abortActiveChat(markCancelled: boolean): void {
    const key = this.activeChatKey;
    const pendingId = this.chatPendingId;
    this.chatBusy = false;
    this.activeChatKey = null;
    this.chatPendingId = null;
    if (markCancelled && pendingId !== null) {
      this.updateChatMessage(pendingId, {
        text: 'Запрос отменён.',
        role: 'note',
        pending: false,
      });
    } else {
      this.persistChat();
      this.paintChat();
    }
    if (key) {
      void browser.runtime
        .sendMessage({ type: 'ABORT_CHAT_REQUEST', requestKey: key })
        .catch(() => undefined);
    }
  }

  /** User pressed the stop button while a request was in flight */
  private cancelChatRequest(): void {
    if (!this.chatBusy) return;
    this.abortActiveChat(true);
  }

  /** Two-step confirm, then wipe the conversation for this video (both roots + storage) */
  private clearChat(): void {
    if (this.chatBusy) {
      this.abortActiveChat(false);
    }
    this.chatMessages = [];
    this.chatHistory = [];
    this.removePersistedChat();
    this.paintChat();
  }

  /** Summary + top-5 transcript cues by word overlap with the question */
  private buildChatContext(question: string): {
    tldr?: string;
    takeaways?: string[];
    cues?: Array<{ startMs: number; text: string }>;
  } {
    const summary = this.activeSummary;
    const tldr = summary?.tldr?.trim() || undefined;
    const takeaways = summary?.takeaways?.map((t) => t.trim()).filter(Boolean).slice(0, 6);

    const tokens = (question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
      (t) => !CHAT_STOP_WORDS.has(t),
    );
    const unique = [...new Set(tokens)];
    const scored: Array<{ startMs: number; text: string; score: number }> = [];
    if (unique.length > 0) {
      for (const cue of this.callbacks.getCues()) {
        const en = cue.text ?? '';
        const ru = cue.translatedText ?? '';
        const hay = `${en} ${ru}`.toLowerCase();
        let score = 0;
        for (const t of unique) {
          if (hay.includes(t)) score += 1;
        }
        if (score > 0) {
          scored.push({
            startMs: cue.startMs,
            text: ru ? `${en} — ${ru}` : en,
            score,
          });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      scored.splice(5);
      scored.sort((a, b) => a.startMs - b.startMs);
    }

    const picked: Array<{ startMs: number; text: string }> = [];
    let total = 0;
    for (const cue of scored) {
      if (total + cue.text.length > 1800) break;
      total += cue.text.length;
      picked.push({ startMs: cue.startMs, text: cue.text });
    }

    return {
      tldr,
      takeaways: takeaways && takeaways.length > 0 ? takeaways : undefined,
      cues: picked.length > 0 ? picked : undefined,
    };
  }

  private async sendChatMessage(): Promise<void> {
    const s = this.activeShadow;
    const input = s?.querySelector<HTMLTextAreaElement>('#sp-chat-input');
    if (!s || !input) return;

    const status = this.callbacks.getStatus();
    if (status.videoId !== this.chatVideoId) {
      this.abortActiveChat(false);
      this.chatVideoId = status.videoId;
      this.resetChatState();
      this.restoreChat();
      this.paintChat();
    }
    // Re-resolve input after a possible reset
    const text = input.value.trim();
    if (!text || this.chatBusy) return;

    input.value = '';
    this.onChatInput();
    this.pushChatMessage('user', text);

    const cfg = this.chatConfig();
    const meta = this.chatModelLabel();
    if (!cfg.apiKey.trim() || !cfg.model.trim()) {
      this.pushChatMessage(
        'note',
        'Нужен ключ OpenRouter и выбранная модель: откройте настройки расширения (Babel Fish → «Чат · OpenRouter»), вставьте ключ и нажмите «Обновить список бесплатных моделей».',
      );
      return;
    }

    this.chatBusy = true;
    this.paintChat();
    const pendingId = this.pushChatMessage('ai', 'Думаю…', meta, true);
    const requestKey = `chat:${this.chatVideoId ?? 'video'}:${pendingId}`;
    this.activeChatKey = requestKey;
    this.chatPendingId = pendingId;

    const context = this.buildChatContext(text);
    let res: OpenRouterChatResponse | undefined;
    try {
      res = (await browser.runtime.sendMessage({
        type: 'OPENROUTER_CHAT',
        videoTitle: status.videoTitle || '',
        channelName: status.channelName || '',
        question: text,
        requestKey,
        history: this.chatHistory.slice(-8),
        context,
        settings: this.callbacks.getSettings(),
      })) as OpenRouterChatResponse | undefined;
    } catch (err) {
      res = {
        ok: false,
        error: err instanceof Error ? err.message : 'не удалось связаться с background',
      };
    }

    // Cancelled (or superseded by a newer request): the bubble already says «Запрос отменён»
    if (this.chatPendingId !== pendingId) {
      return;
    }
    this.chatBusy = false;
    this.activeChatKey = null;
    this.chatPendingId = null;

    if (res?.ok) {
      this.updateChatMessage(pendingId, { text: res.answer, pending: false });
      this.chatHistory.push({ role: 'user', content: text });
      this.chatHistory.push({ role: 'assistant', content: res.answer });
      this.persistChat();
    } else {
      this.updateChatMessage(pendingId, {
        text: res?.aborted ? 'Запрос отменён.' : `Ошибка: ${res?.error ?? 'неизвестная ошибка'}`,
        role: 'note',
        pending: false,
      });
    }
  }

  private isTheaterMode(): boolean {
    const flexy = document.querySelector('ytd-watch-flexy');
    return Boolean(flexy?.hasAttribute('theater'));
  }

  private hasVisibleSidebar(): boolean {
    const secondary = this.findSidebarContainer();
    if (!secondary) return false;
    return secondary.getBoundingClientRect().width >= 260;
  }

  private shouldUseDrawer(): boolean {
    if (document.fullscreenElement || this.isTheaterMode()) return true;
    return !this.hasVisibleSidebar();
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
    this.paintChat();
  }

  private ensureSidebarMounted(): void {
    const container = this.findSidebarContainer();
    if (!container) {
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
      this.paintChat();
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
    this.paintChat();
  }

  private ensureDrawerMounted(): void {
    if (!this.playerEl) return;
    if (this.drawerHost && this.playerEl.contains(this.drawerHost)) {
      this.activeShadow = this.drawerHost.shadowRoot;
      this.mode = 'drawer';
      this.render();
      this.paintChat();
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
    this.paintChat();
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
          this.getLangMode(),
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

    shadow.querySelector('#sp-btn-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.mode === 'drawer') {
        this.closeDrawer();
        if (!document.fullscreenElement && !this.isTheaterMode() && this.hasVisibleSidebar()) {
          this.switchToMode('sidebar', this.expanded);
        }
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

    shadow.querySelector('#sp-tab-chat')?.addEventListener('click', () => {
      this.activeTab = 'chat';
      this.render();
      requestAnimationFrame(() => {
        const input = shadow.querySelector<HTMLTextAreaElement>('#sp-chat-input');
        input?.focus();
      });
    });

    // Suggestion chips fill the composer
    shadow.querySelectorAll<HTMLButtonElement>('.chat-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const input = shadow.querySelector<HTMLTextAreaElement>('#sp-chat-input');
        if (!input) return;
        input.value = chip.dataset.q ?? '';
        this.onChatInput();
        input.focus();
      });
    });

    // Composer behavior
    const input = shadow.querySelector<HTMLTextAreaElement>('#sp-chat-input');
    input?.addEventListener('input', () => this.onChatInput());
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (this.chatBusy) return;
        void this.sendChatMessage();
      }
    });
    shadow.querySelector('#sp-chat-send')?.addEventListener('click', () => {
      if (this.chatBusy) {
        this.cancelChatRequest();
        return;
      }
      void this.sendChatMessage();
    });

    // Copy message text (delegated; the list element persists across re-renders)
    shadow.querySelector<HTMLElement>('#sp-chat-messages')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.msg-copy');
      if (!btn) return;
      const bubble = btn.closest<HTMLElement>('.chat-msg');
      const msgId = Number(bubble?.dataset.msgId ?? '');
      const msg = this.chatMessages.find((m) => m.id === msgId);
      if (!msg) return;
      const done = () => {
        btn.classList.add('copied');
        window.setTimeout(() => btn.classList.remove('copied'), 1200);
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(msg.text).then(done).catch(done);
      } else {
        const ta = document.createElement('textarea');
        ta.value = msg.text;
        ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch { /* best effort */ }
        ta.remove();
        done();
      }
    });

    // Clear chat — two-step inline confirm (button turns red for ~2.5 s)
    const clearBtn = shadow.querySelector<HTMLButtonElement>('#sp-chat-clear');
    clearBtn?.addEventListener('click', () => {
      if (!clearBtn.classList.contains('confirming')) {
        clearBtn.classList.add('confirming');
        const label = clearBtn.querySelector('.chat-clear-label');
        if (label) label.textContent = 'Точно?';
        clearBtn.title = 'Нажмите ещё раз, чтобы удалить диалог';
        if (this.chatClearConfirmTimer !== null) {
          window.clearTimeout(this.chatClearConfirmTimer);
        }
        this.chatClearConfirmTimer = window.setTimeout(() => {
          clearBtn.classList.remove('confirming');
          const l = clearBtn.querySelector('.chat-clear-label');
          if (l) l.textContent = 'Очистить';
          clearBtn.title = 'Очистить чат (сообщения и история)';
          this.chatClearConfirmTimer = null;
          this.syncClearButton(clearBtn.getRootNode() as ShadowRoot);
        }, 2500);
        return;
      }
      if (this.chatClearConfirmTimer !== null) {
        window.clearTimeout(this.chatClearConfirmTimer);
        this.chatClearConfirmTimer = null;
      }
      clearBtn.classList.remove('confirming');
      const label = clearBtn.querySelector('.chat-clear-label');
      if (label) label.textContent = 'Очистить';
      clearBtn.title = 'Очистить чат (сообщения и история)';
      this.clearChat();
    });

    // Model picker popover
    const modelBtn = shadow.querySelector<HTMLButtonElement>('#sp-model-btn');
    modelBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleModelPop();
    });
    shadow.querySelector('#sp-model-refresh')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.refreshModelList();
    });
    shadow.querySelector('#sp-model-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setModelPop(false);
    });
    shadow.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('#sp-open-options')) {
        void browser.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE' }).catch(() => undefined);
        this.setModelPop(false);
        return;
      }
      if (this.isModelPopOpen() && !target.closest('.composer-wrap')) {
        this.setModelPop(false);
      }
    });

    shadow.querySelector<HTMLInputElement>('#sp-search')?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderTranscriptList();
    });

    shadow.querySelector('#sp-lang-ru')?.addEventListener('click', () => {
      void this.callbacks.updateSettings({ subtitleLang: 'ru' });
    });

    shadow.querySelector('#sp-lang-en')?.addEventListener('click', () => {
      void this.callbacks.updateSettings({ subtitleLang: 'en' });
    });

    shadow.querySelector('#sp-lang-both')?.addEventListener('click', () => {
      void this.callbacks.updateSettings({ subtitleLang: 'both' });
    });

    const trList = shadow.querySelector<HTMLElement>('#sp-tr-list');
    trList?.addEventListener(
      'scroll',
      () => {
        this.lastUserTranscriptScroll = Date.now();
      },
      { passive: true },
    );

    shadow.querySelector('#sp-btn-locate')?.addEventListener('click', () => {
      const current = shadow.querySelector<HTMLElement>('.tr-row.current');
      current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  private render(): void {
    const s = this.activeShadow;
    if (!s) return;
    this.applyHighlightColors();
    this.applyPanelColors();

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
        quickCta.textContent = this.activeSummary ? 'Открыть' : 'Создать';
      }
    }

    s.querySelector('#sp-tab-summary')?.classList.toggle('active', this.activeTab === 'summary');
    s.querySelector('#sp-tab-transcript')?.classList.toggle(
      'active',
      this.activeTab === 'transcript',
    );
    s.querySelector('#sp-tab-chat')?.classList.toggle('active', this.activeTab === 'chat');
    s.querySelector('#sp-pane-summary')?.classList.toggle('hidden', this.activeTab !== 'summary');
    s.querySelector('#sp-pane-transcript')?.classList.toggle(
      'hidden',
      this.activeTab !== 'transcript',
    );
    s.querySelector('#sp-pane-chat')?.classList.toggle('hidden', this.activeTab !== 'chat');
    this.updateTranscriptTabLabel();
    this.syncChatChrome();

    const showSummaryActions = this.activeTab === 'summary' && Boolean(this.activeSummary);
    const showCopy =
      showSummaryActions ||
      (this.activeTab === 'transcript' && this.callbacks.getCues().length > 0);
    btnRefresh?.classList.toggle('hidden', !showSummaryActions);
    btnCopy?.classList.toggle('hidden', !showCopy);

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
    tab.textContent = count > 0 ? `Транскрипт (${count})` : 'Транскрипт';
  }

  private renderTranscriptControls(): void {
    const s = this.activeShadow;
    if (!s) return;
    const mode = this.getLangMode();
    s.querySelector('#sp-lang-ru')?.classList.toggle('active', mode === 'ru');
    s.querySelector('#sp-lang-en')?.classList.toggle('active', mode === 'en');
    s.querySelector('#sp-lang-both')?.classList.toggle('active', mode === 'both');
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

    const matcher = createSearchMatcher(this.searchQuery);
    const filtered = this.searchQuery.trim()
      ? cues.filter((c) => matcher(c.text) || matcher(c.translatedText))
      : cues;

    if (filtered.length === 0) {
      list.innerHTML = `<div class="tr-empty">Ничего не найдено по запросу «${this.searchQuery}»</div>`;
      return;
    }

    const mode = this.getLangMode();
    this.wordModels.clear();
    this.lastWordCueId = -1;
    this.lastWordIdx = { en: -1, ru: -1 };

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

      const hasRu = Boolean(cue.translatedText?.trim());
      const ruText = hasRu ? cue.translatedText!.trim() : cue.text;
      const model: CueWordModel = {};

      if (mode === 'both') {
        const stack = document.createElement('div');
        stack.className = 'tr-stack';
        const enLine = this.buildWordLine(cue.text, cue, 'en');
        const ruLine = this.buildWordLine(ruText, cue, 'ru', !hasRu);
        stack.appendChild(enLine.el);
        stack.appendChild(ruLine.el);
        row.appendChild(stack);
        model.en = enLine;
        model.ru = ruLine;
      } else if (mode === 'ru') {
        const ruLine = this.buildWordLine(ruText, cue, 'ru', !hasRu);
        row.appendChild(ruLine.el);
        model.ru = ruLine;
      } else {
        const enLine = this.buildWordLine(cue.text, cue, 'en');
        row.appendChild(enLine.el);
        model.en = enLine;
      }

      this.wordModels.set(cue.id, model);

      row.insertBefore(pill, row.firstChild);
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
            ${PANEL_ICON_SVG}
            <span class="brand-title">Конспект видео</span>
          </div>
          <div class="header-actions">
            <button type="button" id="sp-quick-cta" class="pill-cta ${isDrawer ? 'hidden' : ''}">
              Создать
            </button>
            <div id="sp-expanded-actions" class="header-actions ${isDrawer ? '' : 'hidden'}">
              <button type="button" id="sp-btn-copy" class="icon-btn hidden" title="Копировать в Markdown">MD</button>
              <button type="button" id="sp-btn-refresh" class="icon-btn hidden" title="Обновить конспект">↻</button>
              ${
                isDrawer
                  ? ''
                  : `<button type="button" id="sp-btn-close" class="icon-btn" title="Свернуть" aria-label="Свернуть">⌃</button>`
              }
            </div>
          </div>
        </div>

        <div id="sp-body" class="body ${isDrawer ? '' : 'hidden'}">
          <div class="tabs-bar">
            <button type="button" id="sp-tab-summary" class="tab-btn active">Конспект</button>
            <button type="button" id="sp-tab-transcript" class="tab-btn">Транскрипт</button>
            <button type="button" id="sp-tab-chat" class="tab-btn">Чат</button>
          </div>

          <!-- SUMMARY PANE -->
          <div id="sp-pane-summary" class="pane-summary">
            <div id="sp-sum-err" class="notice-err hidden"></div>

            <div id="sp-sum-empty" class="empty-state">
              <p class="empty-desc">
                Краткий итог, ключевые тезисы и таймкоды на русском по субтитрам ролика.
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

            <div id="sp-sum-result" class="hidden" style="display:flex;flex-direction:column;gap:14px;">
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
          <div id="sp-pane-transcript" class="pane-transcript hidden">
            <div class="tr-toolbar">
              <input type="search" id="sp-search" class="search-input" placeholder="Поиск по транскрипту" />
              <div class="lang-toggle">
                <button type="button" id="sp-lang-ru" class="lang-opt active">RU</button>
                <button type="button" id="sp-lang-en" class="lang-opt">EN</button>
                <button type="button" id="sp-lang-both" class="lang-opt" title="Оба языка: английский приглушенно, русский белым">RU/EN</button>
              </div>
              <button type="button" id="sp-btn-locate" class="icon-btn" title="К текущему моменту">⌖</button>
            </div>
            <div id="sp-tr-list" class="tr-list"></div>
          </div>

          <!-- CHAT PANE (UI skeleton — sending not wired yet) -->
          <div id="sp-pane-chat" class="pane-chat hidden">
            <button type="button" id="sp-chat-clear" class="chat-clear-btn" title="Очистить чат (сообщения и история)" aria-label="Очистить чат" disabled>
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>
              <span class="chat-clear-label">Очистить</span>
            </button>
            <div id="sp-chat-scroll" class="chat-scroll">
              <div id="sp-chat-empty" class="chat-empty">
                <svg class="chat-empty-icon" viewBox="0 0 48 48" fill="none" aria-hidden="true">
                  <path d="M8 14a6 6 0 0 1 6-6h20a6 6 0 0 1 6 6v10a6 6 0 0 1-6 6h-9l-8 7v-7h-3a6 6 0 0 1-6-6V14z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" opacity="0.85"/>
                  <circle cx="18" cy="19" r="1.5" fill="currentColor" opacity="0.85"/>
                  <circle cx="24" cy="19" r="1.5" fill="currentColor" opacity="0.85"/>
                  <circle cx="30" cy="19" r="1.5" fill="currentColor" opacity="0.85"/>
                </svg>
                <div class="chat-empty-title">Спросите о ролике</div>
                <div class="chat-empty-sub">Диалог с облачной моделью (OpenRouter · <span id="sp-chat-empty-model">модель не выбрана</span>). Отвечает по конспекту и транскрипту видео.</div>
                <div class="chat-chips">
                  <button type="button" class="chat-chip" data-q="О чём этот ролик, если коротко?">О чём этот ролик?</button>
                  <button type="button" class="chat-chip" data-q="Объясни простыми словами самое сложное место в ролике">Объясни сложное место</button>
                  <button type="button" class="chat-chip" data-q="Какие 5 главных тезисов из этого видео?">5 главных тезисов</button>
                </div>
              </div>
              <div id="sp-chat-messages" class="chat-messages"></div>
            </div>

            <div id="sp-composer-wrap" class="composer-wrap">
              <div id="sp-model-pop" class="model-pop hidden" role="listbox" aria-label="Модель чата (OpenRouter)">
                <div class="model-pop-head">
                  <span>Модель чата · OpenRouter</span>
                  <div class="model-pop-actions">
                    <button type="button" id="sp-model-refresh" class="model-refresh" title="Обновить список бесплатных моделей" aria-label="Обновить список бесплатных моделей">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
                    </button>
                    <button type="button" id="sp-model-close" class="model-refresh" title="Скрыть список моделей" aria-label="Скрыть список моделей">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>
                    </button>
                  </div>
                </div>
                <div id="sp-model-list" class="model-list"></div>
                <div id="sp-model-foot" class="model-pop-foot">Список не загружен — нажмите «обновить» справа вверху.</div>
              </div>

              <div class="composer">
                <button type="button" id="sp-model-btn" class="model-btn" title="Выбрать модель чата" aria-expanded="false" aria-controls="sp-model-pop">
                  <span id="sp-model-logo" class="model-logo model-logo--sm" style="background: hsl(220 58% 40%)" aria-hidden="true"><span>AI</span></span>
                  <span id="sp-model-name" class="model-btn-text">Модель не выбрана</span>
                  <svg class="model-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
                </button>
                <textarea id="sp-chat-input" class="chat-input" rows="1" placeholder="Спросите о ролике…" aria-label="Сообщение чата"></textarea>
                <button type="button" id="sp-chat-send" class="send-btn" title="Отправить (Enter)" aria-label="Отправить" disabled>
                  <svg class="icon-send" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>
                  <svg class="icon-stop" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }
}
