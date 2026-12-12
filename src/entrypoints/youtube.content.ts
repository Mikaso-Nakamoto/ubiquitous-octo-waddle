import {
  buildChunks,
  findChunkIndexForTime,
  getChunkSizeForProvider,
  planChunksToTranslate,
} from '../lib/chunk-planner';
import {
  applyWindowTranslations,
  buildSentenceWindows,
  buildWindowChunks,
  type WindowChunk,
} from '../lib/sentence-windows';
import { findActiveCue, getTextSegmentAtTime } from '../lib/cue-search';
import { applyGlossaryToCues, extractGlossaryTerms } from '../lib/glossary';
import { parseTimedTextPayload } from '../lib/json3-parser';
import {
  computeCuesFingerprint,
  computeMaxRussianChars,
  mergeRawCuesIntoSentences,
} from '../lib/sentence-merger';
import { loadSettings, saveSettings, subscribeSettings } from '../lib/storage';
import type {
  MergedCue,
  VideoCaptionMeta,
  VideoSummary,
} from '../types/captions';
import {
  BRIDGE_CHANNEL,
  type GenerateSummaryResponse,
  type HealthCheckResponse,
  type IsolatedToMainPayload,
  type MainToIsolatedMessage,
  type PlayerStatusKind,
  type RuntimeRequest,
  type TabTranscriptPayload,
  type TabVideoStatus,
  type LookupTranslateResponse,
  type ThumbnailResponse,
  type TranslateChunkResponse,
} from '../types/messages';
import type { ExtensionSettings } from '../types/settings';
import { SubtitleOverlay } from '../ui/overlay';
import { PipCueTrack } from '../ui/pip-track';
import { PlayerToggleButton } from '../ui/player-button';
import { PlayerSettingsMenu } from '../ui/player-menu';
import { SummaryPanel } from '../ui/summary-panel';
import { EdgePullHandle } from '../ui/edge-pull-handle';

function getWatchVideoId(): string | null {
  if (location.pathname !== '/watch') return null;
  const v = new URLSearchParams(location.search).get('v');
  return v && v.trim() ? v.trim() : null;
}

function isEnglishLang(lang: string): boolean {
  const lower = lang.toLowerCase();
  return lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_');
}

function postToMain(msg: IsolatedToMainPayload): void {
  window.postMessage(
    {
      ...msg,
      channel: BRIDGE_CHANNEL,
      direction: 'isolated-to-main',
    },
    '*',
  );
}

function sendRuntimeMessage<T>(req: RuntimeRequest): Promise<T> {
  return browser.runtime.sendMessage(req) as Promise<T>;
}

/**
 * Firefox/Zen event pages (and Chrome MV3 service workers) are suspended when idle —
 * an ongoing fetch does NOT keep them alive, so a long LM Studio call can outlive the
 * background context and the content script gets "Receiving end does not exist".
 * This wrapper pings the background every 15s while the request is in flight
 * (each message is a browser event that resets the idle timer) and adds a hard timeout.
 */
function sendWithKeepAlive<T>(req: RuntimeRequest, timeoutMs = 360_000): Promise<T> {
  const heartbeat = window.setInterval(() => {
    void browser.runtime
      .sendMessage({ type: 'PING' } satisfies RuntimeRequest)
      .catch(() => undefined);
  }, 15_000);
  const timeout = new Promise<T>((_resolve, reject) => {
    window.setTimeout(
      () =>
        reject(
          new Error(
            'LM Studio не ответил за 6 минут. Проверьте, что Local Server запущен и модель отвечает; попробуйте другую модель или более короткое видео.',
          ),
        ),
      timeoutMs,
    );
  });
  return Promise.race([sendRuntimeMessage<T>(req), timeout]).finally(() =>
    window.clearInterval(heartbeat),
  );
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_idle',
  world: 'ISOLATED',

  main() {
    const controller = new YouTubeSubtitleController();
    void controller.init();
  },
});

class YouTubeSubtitleController {
  private settings!: ExtensionSettings;
  private overlay = new SubtitleOverlay();
  private readonly pipTrack = new PipCueTrack();
  private playerBtn: PlayerToggleButton;
  private playerMenu: PlayerSettingsMenu;
  private summaryPanel: SummaryPanel;
  private edgeHandle: EdgePullHandle;

  private currentVideoId: string | null = null;
  private currentVideoTitle = '';
  private currentChannelName = '';
  private currentMeta: VideoCaptionMeta | null = null;
  private capturedEnglishUrl: string | null = null;
  private capturedTrackKind = '';
  private trackKey = 'default';

  private cues: MergedCue[] = [];
  private chunks: WindowChunk[] = [];
  private translatedChunks = new Set<number>();
  private inFlightChunks = new Map<number, string>();
  private failedChunks = new Map<number, number>();
  private consecutiveRateLimits = 0;
  /** Gemini free tier: after a 429, hold off starting new chunks until this time */
  private geminiBlockedUntil = 0;
  /** Google gtx free tier is aggressively limited: after repeated 429s, hold off new chunks until this time */
  private googleBlockedUntil = 0;
  private usedYoutubeFallback = false;

  private status: PlayerStatusKind = 'idle';
  private statusMessage = 'Готово';
  private resolvedModel: string | undefined;

  private videoEl: HTMLVideoElement | null = null;
  private playerEl: HTMLElement | null = null;
  private rafId: number | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingYoutubeFallbackReqId: string | null = null;
  private pendingTranscriptReqId: string | null = null;
  private sessionSeq = 0;

  constructor() {
    this.playerBtn = new PlayerToggleButton(
      () => this.playerMenu.toggle(),
      () => void this.toggleEnabled(),
    );

    const seekVideo = (timeSec: number) => {
      if (this.videoEl && Number.isFinite(timeSec)) {
        this.videoEl.currentTime = Math.max(0, timeSec);
        this.renderCurrentSubtitle();
        this.summaryPanel.syncPlaybackTime(this.videoEl.currentTime);
        if (this.videoEl.paused) {
          void this.videoEl.play().catch(() => {});
        }
      }
    };

    this.summaryPanel = new SummaryPanel({
      getSettings: () => this.settings,
      updateSettings: (patch) => this.updateSettings(patch),
      getStatus: () => this.getStatusSnapshot(),
      getCues: () => this.cues,
      getCurrentTimeSec: () => this.videoEl?.currentTime ?? 0,
      ensureTranscriptLoaded: async () => {
        await this.getTranscriptForSummary();
        return this.cues;
      },
      seekTo: seekVideo,
      getCachedSummary: (videoId, settings) =>
        sendRuntimeMessage<VideoSummary | null>({
          type: 'GET_CACHED_SUMMARY',
          videoId,
          settings,
        }),
      generateSummary: async (forceRefresh) => {
        const transcript = await this.getTranscriptForSummary();
        if (!transcript || transcript.cues.length === 0) {
          return {
            ok: false,
            error: 'У этого видео не найдены английские субтитры для конспекта.',
          };
        }
        return sendWithKeepAlive<GenerateSummaryResponse>({
          type: 'GENERATE_SUMMARY',
          videoId: transcript.videoId,
          videoTitle: transcript.videoTitle,
          channelName: transcript.channelName,
          cues: transcript.cues,
          settings: this.settings,
          forceRefresh,
        });
      },
      lookupTranslate: (text, sourceLang) =>
        sendRuntimeMessage<LookupTranslateResponse>({
          type: 'LOOKUP_TRANSLATE',
          text,
          sourceLang,
          targetLang: this.settings.translationTarget,
        }),
      onEdgeDrawerStateChanged: () => this.edgeHandle?.refreshOpenState(),
    });

    this.edgeHandle = new EdgePullHandle({
      getVideoId: () => this.currentVideoId,
      isDrawerOpen: () => this.summaryPanel.isEdgeDrawerOpen(),
      toggleDrawer: () => {
        this.summaryPanel.toggleEdgeDrawer();
        window.setTimeout(() => this.edgeHandle.refreshOpenState(), 60);
      },
      fetchThumbnailDataUrl: async (videoId) => {
        try {
          const res = await sendRuntimeMessage<ThumbnailResponse>({
            type: 'GET_VIDEO_THUMBNAIL',
            videoId,
          });
          return res?.ok ? res.dataUrl : null;
        } catch {
          return null;
        }
      },
    });

    this.playerMenu = new PlayerSettingsMenu({
      getSettings: () => this.settings,
      updateSettings: (patch) => this.updateSettings(patch),
      getStatus: () => this.getStatusSnapshot(),
      openSummaryWorkspace: (tab) => this.summaryPanel.openWorkspace(tab),
      testConnection: (settings) =>
        sendRuntimeMessage<HealthCheckResponse>({
          type: 'HEALTH_CHECK',
          settings,
        }),
      clearCache: async () => {
        await sendRuntimeMessage({ type: 'CLEAR_CACHE' });
        this.summaryPanel.resetForNewVideo(this.currentVideoId);
      },
      openOptionsPage: async () => {
        await sendRuntimeMessage({ type: 'OPEN_OPTIONS_PAGE' });
      },
      onOpenChange: (open) => {
        this.playerBtn.setMenuOpen(open);
      },
    });
  }

  async init(): Promise<void> {
    this.pipTrack.onPipChange = (active) => this.overlay.setPipMode(active);
    this.settings = await loadSettings();
    this.overlay.setBgOpacity(this.settings.bgOpacity);
    this.overlay.setSubtitlePosition(this.settings.subtitlePosition);
    this.overlay.onPositionChange = (pos) =>
      void this.updateSettings({ subtitlePosition: pos });

    subscribeSettings((next) => this.handleSettingsChanged(next));

    window.addEventListener('message', (e) => this.handleMainMessage(e));
    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
    window.addEventListener('yt-navigate-finish', () => this.onRouteChange());
    window.addEventListener('popstate', () => this.onRouteChange());

    setInterval(() => {
      const vid = getWatchVideoId();
      if (vid !== this.currentVideoId) {
        this.onRouteChange();
      } else if (vid && this.playerEl && !document.contains(this.playerEl)) {
        this.attachToPlayer();
      } else if (vid && this.playerEl) {
        this.playerBtn.mount(this.playerEl);
        this.summaryPanel.ensureMounted();
        this.edgeHandle.mount(this.playerEl);
        this.edgeHandle.refreshOpenState();
      }
    }, 1500);

    browser.runtime.onMessage.addListener((msg: unknown) => {
      if (!msg || typeof msg !== 'object') return undefined;
      const m = msg as { type?: string; timeSec?: number };

      if (m.type === 'CONTENT_GET_STATUS') {
        return Promise.resolve(this.getStatusSnapshot());
      }

      if (m.type === 'CONTENT_GET_TRANSCRIPT') {
        return this.getTranscriptForSummary();
      }

      if (m.type === 'CONTENT_SEEK_TO' && typeof m.timeSec === 'number') {
        if (this.videoEl && Number.isFinite(m.timeSec)) {
          this.videoEl.currentTime = Math.max(0, m.timeSec);
          if (this.videoEl.paused) {
            void this.videoEl.play().catch(() => {});
          }
          return Promise.resolve({ ok: true });
        }
        return Promise.resolve({ ok: false });
      }

      return undefined;
    });

    this.onRouteChange();
  }

  private getStatusSnapshot(): TabVideoStatus {
    return {
      videoId: this.currentVideoId,
      videoTitle: this.currentVideoTitle,
      channelName: this.currentChannelName,
      durationSec: Math.round(this.videoEl?.duration || 0),
      hasTranscript: this.cues.length > 0,
      status: this.status,
      message: this.statusMessage,
      provider: this.settings.provider,
      resolvedModel: this.resolvedModel,
      translatedChunks: this.translatedChunks.size,
      totalChunks: this.chunks.length,
      playbackRate: this.videoEl?.playbackRate ?? 1,
    };
  }

  private async getTranscriptForSummary(): Promise<TabTranscriptPayload | null> {
    if (!this.currentVideoId) return null;

    // If subtitles weren't loaded yet (e.g. translation was OFF), trigger passive load now
    if (this.cues.length === 0) {
      this.requestEnglishTrack(true, false);
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 200));
        if (this.cues.length > 0) break;
        if (this.currentMeta && !this.currentMeta.englishTrack) break;
      }
    }

    if (this.cues.length === 0) return null;

    return {
      videoId: this.currentVideoId,
      videoTitle: this.currentVideoTitle,
      channelName: this.currentChannelName,
      durationSec: Math.round(this.videoEl?.duration || 0),
      videoUrl: location.href,
      cues: this.cues.map((c) => ({
        startMs: c.startMs,
        endMs: c.endMs,
        text: c.text,
      })),
    };
  }

  private async toggleEnabled(): Promise<void> {
    await saveSettings({ enabled: !this.settings.enabled });
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== 'KeyR') return;

    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (!getWatchVideoId()) return;
    e.preventDefault();
    void this.toggleEnabled();
  }

  private handleSettingsChanged(next: ExtensionSettings): void {
    const prev = this.settings;
    this.settings = next;

    this.overlay.setBgOpacity(next.bgOpacity);
    this.overlay.setSubtitlePosition(next.subtitlePosition);
    this.playerMenu.syncFromState();
    this.renderCurrentSubtitle();
    this.summaryPanel.onExternalSettingsChanged();

    const providerChanged =
      prev.provider !== next.provider ||
      prev.lmstudio.baseUrl !== next.lmstudio.baseUrl ||
      prev.lmstudio.model !== next.lmstudio.model ||
      prev.openai.baseUrl !== next.openai.baseUrl ||
      prev.openai.model !== next.openai.model ||
      prev.openai.apiKey !== next.openai.apiKey ||
      prev.gemini.model !== next.gemini.model ||
      prev.gemini.apiKey !== next.gemini.apiKey;

    // The Google gtx cache is namespaced per target language, so switching
    // RU↔UA↔BE must re-bind too. LLM legs ignore translationTarget — no re-bind there.
    const retranslateNeeded =
      providerChanged ||
      (prev.translationTarget !== next.translationTarget && next.provider === 'google');

    if (!this.currentVideoId) return;

    if (!next.enabled) {
      this.abortAllInFlight();
      this.overlay.setVisible(false);
      this.overlay.setNativeCaptionsHidden(false);
      this.pushSubtitle(null, next.subtitleLang);
      this.overlay.setStatusHint('');
      this.setStatus('disabled', 'Babel Fish выключен');
      this.stopRenderLoop();
      return;
    }

    if (!prev.enabled && next.enabled) {
      this.overlay.setVisible(true);
      this.startRenderLoop();
      if (this.cues.length > 0) {
        this.overlay.setNativeCaptionsHidden(true);
        if (retranslateNeeded) {
          void this.rebindChunksForCurrentProvider();
        } else {
          this.setStatus(
            this.translatedChunks.size > 0 ? 'ready' : 'translating',
            this.translatedChunks.size > 0 ? this.readyStatusMessage() : 'Перевод...',
          );
          this.scheduleLookahead();
        }
      } else {
        this.requestEnglishTrack(true, true);
      }
      return;
    }

    if (retranslateNeeded && this.cues.length > 0) {
      void this.rebindChunksForCurrentProvider();
    }
  }

  private onRouteChange(): void {
    const videoId = getWatchVideoId();

    if (!videoId) {
      this.resetVideoState();
      this.currentVideoId = null;
      this.detachVideoListeners();
      this.overlay.unmount();
      this.playerBtn.unmount();
      this.playerMenu.unmount();
      this.summaryPanel.unmount();
      this.playerEl = null;
      return;
    }

    if (videoId === this.currentVideoId && this.playerEl && document.contains(this.playerEl)) {
      return;
    }

    this.resetVideoState();
    this.currentVideoId = videoId;
    this.sessionSeq++;
    this.summaryPanel.resetForNewVideo(videoId);

    this.attachToPlayer();

    if (this.settings.enabled) {
      this.overlay.setVisible(true);
      this.requestEnglishTrack(true, true);
      this.startRenderLoop();
    } else {
      this.overlay.setVisible(false);
      this.overlay.setNativeCaptionsHidden(false);
      this.setStatus('disabled', 'Babel Fish выключен');
      this.requestEnglishTrack(false, false);
    }
  }

  private resetVideoState(): void {
    this.abortAllInFlight();
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.currentMeta = null;
    this.currentVideoTitle = '';
    this.currentChannelName = '';
    this.capturedEnglishUrl = null;
    this.capturedTrackKind = '';
    this.trackKey = 'default';
    this.cues = [];
    this.chunks = [];
    this.translatedChunks.clear();
    this.inFlightChunks.clear();
    this.failedChunks.clear();
    this.consecutiveRateLimits = 0;
    this.geminiBlockedUntil = 0;
    this.googleBlockedUntil = 0;
    this.usedYoutubeFallback = false;
    this.resolvedModel = undefined;
    this.pendingYoutubeFallbackReqId = null;
    this.pendingTranscriptReqId = null;
    this.pushSubtitle(null, this.settings.subtitleLang);
    this.overlay.setStatusHint('');
    this.overlay.setNativeCaptionsHidden(false);
    this.playerMenu.resetForNewVideo();
    this.stopRenderLoop();
  }

  private attachToPlayer(): void {
    const findAndMount = (attempt = 0) => {
      if (!this.currentVideoId) return;
      const player = document.querySelector<HTMLElement>('.html5-video-player');
      const video = player?.querySelector<HTMLVideoElement>('video.html5-main-video') ?? null;

      if (!player || !video) {
        if (attempt < 20) {
          setTimeout(() => findAndMount(attempt + 1), 250);
        }
        return;
      }

      this.playerEl = player;
      this.overlay.mount(player);
      this.overlay.setBgOpacity(this.settings.bgOpacity);
      this.overlay.setVisible(this.settings.enabled);
      this.playerBtn.mount(player);
      this.playerMenu.mount(player);
      this.summaryPanel.mount(player);
      this.edgeHandle.mount(player);

      this.attachVideoListeners(video);
      this.syncPlayerButton();
    };

    findAndMount();
  }

  private onVideoTimeUpdate = () => {
    this.renderCurrentSubtitle();
    if (this.videoEl) {
      this.summaryPanel.syncPlaybackTime(this.videoEl.currentTime);
    }
    if (this.settings.enabled && this.chunks.length > 0 && !this.usedYoutubeFallback) {
      this.scheduleLookahead();
    }
  };

  private onVideoSeeked = () => {
    this.renderCurrentSubtitle();
    if (this.videoEl) {
      this.summaryPanel.syncPlaybackTime(this.videoEl.currentTime);
    }
    if (!this.settings.enabled || this.chunks.length === 0 || this.usedYoutubeFallback) return;
    this.abortOutOfWindowRequests();
    this.scheduleLookahead();
  };

  private onVideoRateChange = () => {
    if (!this.videoEl) return;
    const rate = this.videoEl.playbackRate || 1;
    this.overlay.setFastMode(rate >= 1.5);
    this.renderCurrentSubtitle();
    if (this.settings.enabled && this.chunks.length > 0 && !this.usedYoutubeFallback) {
      this.scheduleLookahead();
    }
  };

  private onVideoPlay = () => {
    if (!this.settings.enabled) return;
    this.startRenderLoop();
    if (this.chunks.length > 0 && !this.usedYoutubeFallback) {
      this.scheduleLookahead();
    }
  };

  private onVideoPause = () => {
    this.renderCurrentSubtitle();
  };

  private attachVideoListeners(video: HTMLVideoElement): void {
    if (this.videoEl === video) return;
    this.detachVideoListeners();
    this.videoEl = video;
    video.addEventListener('timeupdate', this.onVideoTimeUpdate);
    video.addEventListener('seeked', this.onVideoSeeked);
    video.addEventListener('ratechange', this.onVideoRateChange);
    video.addEventListener('play', this.onVideoPlay);
    video.addEventListener('pause', this.onVideoPause);
    this.pipTrack.attach(video);
    this.overlay.setFastMode((video.playbackRate || 1) >= 1.5);
  }

  private detachVideoListeners(): void {
    if (!this.videoEl) return;
    this.videoEl.removeEventListener('timeupdate', this.onVideoTimeUpdate);
    this.videoEl.removeEventListener('seeked', this.onVideoSeeked);
    this.videoEl.removeEventListener('ratechange', this.onVideoRateChange);
    this.videoEl.removeEventListener('play', this.onVideoPlay);
    this.videoEl.removeEventListener('pause', this.onVideoPause);
    this.pipTrack.detach();
    this.videoEl = null;
  }

  /** Одни и те же субтитры идут и в DOM-оверлей, и в PiP-трек */
  private pushSubtitle(
    payload: { en?: string; ru?: string } | null,
    mode: ExtensionSettings['subtitleLang'],
  ): void {
    this.overlay.setSubtitle(payload, mode);
    this.pipTrack.setSubtitle(payload, mode);
  }

  private adShowingNow(): boolean {
    const p = this.playerEl;
    return (
      !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'))
    );
  }

  private requestEnglishTrack(
    activatePlayerCaptions: boolean,
    hideNativeImmediately: boolean,
  ): void {
    if (!this.currentVideoId) return;
    const videoId = this.currentVideoId;
    const seq = this.sessionSeq;

    if (activatePlayerCaptions && hideNativeImmediately) {
      this.overlay.setNativeCaptionsHidden(true);
      this.setStatus('loading_track', 'Загрузка английских субтитров...');
      this.overlay.setStatusHint('Загрузка субтитров...');
    }

    postToMain({
      type: 'PREPARE_ENGLISH_TRACK',
      videoId,
      activatePlayerCaptions,
    });

    if (activatePlayerCaptions) {
      if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
      this.fallbackTimer = setTimeout(() => {
        if (this.sessionSeq !== seq || this.cues.length > 0) return;
        if (this.currentMeta && !this.currentMeta.englishTrack) return;
        const reqId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        this.pendingTranscriptReqId = reqId;
        postToMain({
          type: 'FETCH_TRANSCRIPT_FALLBACK',
          requestId: reqId,
          videoId,
        });
      }, 4200);
    }
  }

  private handleMainMessage(event: MessageEvent): void {
    if (event.source !== window) return;
    const msg = event.data as MainToIsolatedMessage | undefined;
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'main-to-isolated') {
      return;
    }

    switch (msg.type) {
      case 'TRACK_META_READY':
        this.handleTrackMeta(msg.meta);
        break;
      case 'TIMEDTEXT_CAPTURED':
        this.handleTimedTextCaptured(msg);
        break;
      case 'FALLBACK_RU_TIMEDTEXT':
        this.handleYoutubeRuFallbackResult(msg);
        break;
      case 'TRANSCRIPT_FALLBACK_RESULT':
        this.handleTranscriptFallbackResult(msg);
        break;
    }
  }

  private handleTrackMeta(meta: VideoCaptionMeta): void {
    if (meta.videoId !== this.currentVideoId) return;
    this.currentMeta = meta;
    this.currentVideoTitle = meta.videoTitle;
    this.currentChannelName = meta.channelName;

    if (!meta.englishTrack) {
      if (this.fallbackTimer) {
        clearTimeout(this.fallbackTimer);
        this.fallbackTimer = null;
      }
      this.overlay.setNativeCaptionsHidden(false);
      this.overlay.setStatusHint('');
      this.setStatus('no_english_captions', 'Английские субтитры не найдены');
      return;
    }
  }

  private handleTimedTextCaptured(
    msg: Extract<MainToIsolatedMessage, { type: 'TIMEDTEXT_CAPTURED' }>,
  ): void {
    if (msg.videoId !== this.currentVideoId) return;
    if (msg.tlang || !isEnglishLang(msg.lang)) return;

    const normalizedKind = msg.kind === 'asr' ? 'asr' : 'manual';
    if (this.cues.length > 0 && this.capturedTrackKind === 'manual' && normalizedKind === 'asr') {
      return;
    }
    if (this.cues.length > 0 && this.capturedTrackKind === normalizedKind) {
      this.capturedEnglishUrl = msg.url;
      return;
    }

    const rawCues = parseTimedTextPayload(msg.body);
    if (rawCues.length === 0) return;

    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }

    this.capturedEnglishUrl = msg.url;
    this.capturedTrackKind = normalizedKind;

    const glossaryTerms = extractGlossaryTerms(this.currentVideoTitle, this.currentChannelName);
    const merged = applyGlossaryToCues(
      mergeRawCuesIntoSentences(rawCues, {
        isManualTrack: normalizedKind === 'manual',
      }),
      glossaryTerms,
    );
    if (merged.length === 0) return;

    this.cues = merged;
    const fp = computeCuesFingerprint(merged);
    this.trackKey = `${msg.lang}:${normalizedKind}:v4:${fp}`;
    this.summaryPanel.onTranscriptUpdated();
    void this.rebindChunksForCurrentProvider();
  }

  private handleTranscriptFallbackResult(
    msg: Extract<MainToIsolatedMessage, { type: 'TRANSCRIPT_FALLBACK_RESULT' }>,
  ): void {
    if (msg.requestId !== this.pendingTranscriptReqId) return;
    this.pendingTranscriptReqId = null;

    if (!msg.ok || !msg.cues || msg.cues.length === 0) {
      if (this.cues.length === 0) {
        this.overlay.setNativeCaptionsHidden(false);
        this.overlay.setStatusHint('');
        this.setStatus(
          'error',
          'Не удалось перехватить субтитры YouTube (включите CC и обновите вкладку)',
        );
      }
      return;
    }

    if (this.cues.length > 0) return;

    const merged = mergeRawCuesIntoSentences(msg.cues);
    this.cues = merged;
    this.capturedTrackKind = 'transcript';
    const fp = computeCuesFingerprint(merged);
    this.trackKey = `en:transcript:v4:${fp}`;
    if (this.cues.length > 0) {
      void this.rebindChunksForCurrentProvider();
    }
  }

  private async rebindChunksForCurrentProvider(): Promise<void> {
    if (!this.currentVideoId || this.cues.length === 0) return;
    const seq = this.sessionSeq;

    this.abortAllInFlight();
    this.translatedChunks.clear();
    this.failedChunks.clear();
    this.consecutiveRateLimits = 0;
    this.geminiBlockedUntil = 0;
    this.googleBlockedUntil = 0;
    this.usedYoutubeFallback = false;
    this.resolvedModel = undefined;

    for (const cue of this.cues) {
      cue.translatedText = undefined;
    }

    const chunkSize = getChunkSizeForProvider(this.settings.provider);
    const windows = buildSentenceWindows(this.cues);
    this.chunks = buildWindowChunks(windows, this.cues, chunkSize);

    try {
      const cachedMap = await sendRuntimeMessage<Record<number, Record<number, string>>>({
        type: 'GET_CACHED_CHUNKS',
        videoId: this.currentVideoId,
        trackKey: this.trackKey,
        settings: this.settings,
      });

      if (this.sessionSeq !== seq) return;

      if (cachedMap && typeof cachedMap === 'object') {
        for (const [chunkIdxStr, translations] of Object.entries(cachedMap)) {
          const chunkIdx = Number(chunkIdxStr);
          const chunk = this.chunks[chunkIdx];
          if (!chunk || !translations) continue;
          applyWindowTranslations(chunk, translations);
          if (chunk.cues.every((c) => !!c.translatedText?.trim())) {
            this.translatedChunks.add(chunkIdx);
          }
        }
      }
    } catch {
      // Cache read error is non-fatal
    }

    if (!this.settings.enabled) {
      this.summaryPanel.onTranscriptUpdated();
      return;
    }

    this.overlay.setNativeCaptionsHidden(true);
    this.overlay.setVisible(true);
    this.renderCurrentSubtitle();
    this.summaryPanel.onTranscriptUpdated();
    this.scheduleLookahead();
  }

  private async updateSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const next = await saveSettings(patch);
    this.handleSettingsChanged(next);
    return next;
  }

  private getMaxConcurrency(): number {
    return this.settings.provider === 'lmstudio' || this.settings.provider === 'gemini'
      ? 1
      : 2;
  }

  /** Target-aware status line for the ready state (Google: RU/UA/BE, LLM legs: RU) */
  private readyStatusMessage(): string {
    const s = this.settings;
    if (s.provider === 'google' && s.translationTarget === 'uk') {
      return 'Украинские субтитры активны';
    }
    if (s.provider === 'google' && s.translationTarget === 'be') {
      return 'Белорусские субтитры активны';
    }
    return 'Русские субтитры активны';
  }

  /**
   * Last-resort degradation: fill cues of a chunk that never got a Russian translation
   * with the English source text, so subtitles never disappear entirely.
   * Not written to cache — the next session will try the provider again.
   */
  private applyEnglishFallbackForChunk(chunkIndex: number): boolean {
    const chunk = this.chunks[chunkIndex];
    if (!chunk) return false;
    let changed = false;
    for (const cue of chunk.cues) {
      if (!cue.translatedText?.trim()) {
        cue.translatedText = cue.text;
        changed = true;
      }
    }
    if (changed) {
      this.translatedChunks.add(chunkIndex);
      console.warn(`[babel-fish] Chunk ${chunkIndex} fell back to English after 3 failed attempts`);
    }
    return changed;
  }

  private scheduleLookahead(): void {
    if (!this.settings.enabled || !this.currentVideoId || this.chunks.length === 0) return;
    if (this.usedYoutubeFallback) return;

    const currentTimeMs = Math.round((this.videoEl?.currentTime ?? 0) * 1000);
    const playbackRate = this.videoEl?.playbackRate ?? 1;
    const isPaused = this.videoEl?.paused ?? false;

    const plan = planChunksToTranslate({
      chunks: this.chunks,
      currentTimeMs,
      playbackRate,
      isPaused,
      translatedChunkIndices: this.translatedChunks,
      inFlightChunkIndices: new Set(this.inFlightChunks.keys()),
    });

    const maxConc = this.getMaxConcurrency();
    let appliedEnglishFallback = false;
    const geminiPaused =
      this.settings.provider === 'gemini' && Date.now() < this.geminiBlockedUntil;
    const googlePaused =
      this.settings.provider === 'google' && Date.now() < this.googleBlockedUntil;
    if (geminiPaused || googlePaused) {
      const until = geminiPaused ? this.geminiBlockedUntil : this.googleBlockedUntil;
      const waitMs = Math.max(1000, until - Date.now());
      if (geminiPaused) {
        this.setStatus('translating', 'Gemini временно ограничил запросы (429): пауза…');
        this.overlay.setStatusHint('Лимит Gemini: пауза…');
      } else {
        this.setStatus('translating', 'Google Translate временно ограничил запросы (429): пауза…');
        this.overlay.setStatusHint('Лимит Google: пауза…');
      }
      window.setTimeout(() => this.scheduleLookahead(), waitMs);
    }
    for (const chunkIdx of plan) {
      if (geminiPaused || googlePaused) break;
      if (this.inFlightChunks.size >= maxConc) break;
      const fails = this.failedChunks.get(chunkIdx) ?? 0;
      if (fails >= 3) {
        // Model keeps failing on this chunk — never leave sentences blank:
        // show the English source as a last resort and stop retrying.
        appliedEnglishFallback = this.applyEnglishFallbackForChunk(chunkIdx) || appliedEnglishFallback;
        continue;
      }
      void this.translateChunk(chunkIdx);
    }
    if (appliedEnglishFallback) {
      this.renderCurrentSubtitle();
      this.summaryPanel.onTranscriptUpdated();
    }

    const currentChunkIdx = findChunkIndexForTime(this.chunks, currentTimeMs);
    if (currentChunkIdx !== -1 && !this.translatedChunks.has(currentChunkIdx)) {
      if (this.inFlightChunks.has(currentChunkIdx)) {
        this.setStatus('translating', 'Перевод текущего фрагмента...');
        this.overlay.setStatusHint('Перевод...');
      }
    } else if (this.translatedChunks.size > 0) {
      this.overlay.setStatusHint('');
      this.setStatus('ready', this.readyStatusMessage());
    }
  }

  private async translateChunk(chunkIndex: number): Promise<void> {
    if (!this.currentVideoId) return;
    const chunk = this.chunks[chunkIndex];
    if (!chunk) return;

    const seq = this.sessionSeq;
    const videoId = this.currentVideoId;
    const requestKey = `${videoId}:${seq}:${chunkIndex}:${Date.now()}`;
    this.inFlightChunks.set(chunkIndex, requestKey);

    const previousContext: string[] = [];
    if (chunkIndex > 0) {
      const prevChunk = this.chunks[chunkIndex - 1];
      for (const c of prevChunk.cues.slice(-3)) {
        if (c.translatedText) previousContext.push(c.translatedText);
      }
    }

    const windows = chunk.windows ?? [];
    if (windows.length === 0) {
      // Defensive: chunks built without windows (YouTube fallback) need no provider call
      this.translatedChunks.add(chunkIndex);
      this.inFlightChunks.delete(chunkIndex);
      return;
    }
    const cueById = new Map(chunk.cues.map((c) => [c.id, c]));

    try {
      const response = await sendRuntimeMessage<TranslateChunkResponse>({
        type: 'TRANSLATE_CHUNK',
        requestKey,
        videoId,
        trackKey: this.trackKey,
        videoTitle: this.currentVideoTitle,
        channelName: this.currentChannelName,
        chunkIndex,
        items: windows.map((w) => ({
          id: w.id,
          text: w.text,
          maxChars: w.cueIds.reduce((sum, id) => {
            const c = cueById.get(id);
            return sum + (c ? computeMaxRussianChars(c.endMs - c.startMs) : 0);
          }, 0),
        })),
        previousContext,
        settings: this.settings,
      });

      if (this.sessionSeq !== seq) return;

      if (response.ok) {
        this.consecutiveRateLimits = 0;
        this.failedChunks.delete(chunkIndex);
        if (response.resolvedModel) {
          this.resolvedModel = response.resolvedModel;
        }
        applyWindowTranslations(chunk, response.translations);
        if (chunk.cues.every((c) => !!c.translatedText?.trim())) {
          this.translatedChunks.add(chunkIndex);
        } else {
          const prevFails = this.failedChunks.get(chunkIndex) ?? 0;
          this.failedChunks.set(chunkIndex, prevFails + 1);
        }
        this.renderCurrentSubtitle();
        this.playerMenu.syncFromState();
        this.summaryPanel.onTranscriptUpdated();
      } else if (!response.aborted) {
        if (response.rateLimited && this.settings.provider === 'gemini') {
          // Quota exhaustion is transient, not a model failure — never count it
          // toward the 3-strikes English fallback; pause and retry instead.
          this.geminiBlockedUntil = Date.now() + 45_000;
          this.setStatus('translating', 'Gemini временно ограничил запросы (429): пауза ~45 с');
          this.overlay.setStatusHint('Лимит Gemini: пауза…');
          // finally { scheduleLookahead() } fires next: sees geminiBlockedUntil
          // and parks a retry timer instead of burning the 3-strikes budget.
          return;
        }

        // 429 from Google is transient quota, not a model failure — do NOT count it
        // toward the 3-strikes English fallback; back off and retry instead.
        const isGoogleRateLimit =
          response.rateLimited && this.settings.provider === 'google';
        if (!isGoogleRateLimit) {
          const nextFail = (this.failedChunks.get(chunkIndex) ?? 0) + 1;
          this.failedChunks.set(chunkIndex, nextFail);
        }

        if (isGoogleRateLimit) {
          this.consecutiveRateLimits++;
          if (this.consecutiveRateLimits >= 3) {
            this.consecutiveRateLimits = 0;
            if (this.settings.translationTarget === 'ru') {
              // Russian keeps the YouTube auto-translate escape hatch
              this.handleGoogleRateLimitExceeded();
            } else {
              // UA/BE have no fallback language — pause and self-heal once the limit lifts
              this.googleBlockedUntil = Date.now() + 60_000;
              this.setStatus('translating', 'Google временно ограничил запросы (429): пауза ~60 с');
              this.overlay.setStatusHint('Лимит Google: пауза…');
            }
            return;
          }
        }

        this.setStatus('error', response.error);
        const currentTimeMs = Math.round((this.videoEl?.currentTime ?? 0) * 1000);
        if (findChunkIndexForTime(this.chunks, currentTimeMs) === chunkIndex) {
          this.overlay.setStatusHint(response.error.slice(0, 72));
        }
      }
    } catch (err) {
      if (this.sessionSeq !== seq) return;
      const msg = err instanceof Error ? err.message : 'Ошибка связи с фоновым модулем';
      this.setStatus('error', msg);
    } finally {
      if (this.inFlightChunks.get(chunkIndex) === requestKey) {
        this.inFlightChunks.delete(chunkIndex);
      }
      if (this.sessionSeq === seq && this.settings.enabled && !this.usedYoutubeFallback) {
        this.scheduleLookahead();
      }
    }
  }

  private handleGoogleRateLimitExceeded(): void {
    if (this.settings.provider === 'google' && this.settings.translationTarget !== 'ru') {
      // UA/BE have no Russian YouTube fallback — never swap languages silently
      this.setStatus(
        'error',
        'Google Translate ограничил запросы (429). Для украинского/белорусского резервного перевода нет — подождите минуту и попробуйте снова, либо вернитесь на русский.',
      );
      this.overlay.setStatusHint('Лимит Google · для UA/BE резерва нет');
      return;
    }
    if (this.currentMeta?.supportsYoutubeRuAutoTranslate && this.capturedEnglishUrl) {
      const reqId = `ytru_${Date.now()}`;
      this.pendingYoutubeFallbackReqId = reqId;
      this.overlay.setStatusHint('Переключение на перевод YouTube...');
      postToMain({
        type: 'FETCH_YOUTUBE_RU_FALLBACK',
        requestId: reqId,
        videoId: this.currentVideoId!,
        capturedEnglishUrl: this.capturedEnglishUrl,
      });
      return;
    }

    this.setStatus(
      'error',
      'Google Translate временно ограничен (429). В этом видео нет автоперевода YouTube на RU — переключитесь на LM Studio или LLM API.',
    );
    this.overlay.setStatusHint('Лимит Google · переключитесь на LM Studio');
  }

  private handleYoutubeRuFallbackResult(
    msg: Extract<MainToIsolatedMessage, { type: 'FALLBACK_RU_TIMEDTEXT' }>,
  ): void {
    if (msg.requestId !== this.pendingYoutubeFallbackReqId) return;
    this.pendingYoutubeFallbackReqId = null;

    if (this.settings.provider !== 'google' || this.settings.translationTarget !== 'ru') {
      // Target changed while the Russian fallback was in flight — discard it.
      this.setStatus(
        'error',
        'Резервный перевод YouTube доступен только на русском — подождите минуту и попробуйте снова.',
      );
      this.overlay.setStatusHint('Лимит Google · резерв только на русском');
      return;
    }

    if (!msg.ok || !msg.body) {
      this.setStatus(
        'error',
        'Google Translate временно ограничен, а fallback YouTube недоступен. Попробуйте LM Studio.',
      );
      this.overlay.setStatusHint('Ошибка перевода · попробуйте LM Studio');
      return;
    }

    const ruRaw = parseTimedTextPayload(msg.body);
    if (ruRaw.length === 0) return;

    this.abortAllInFlight();
    this.usedYoutubeFallback = true;
    const ruMerged = mergeRawCuesIntoSentences(ruRaw).map((c) => ({
      ...c,
      translatedText: c.text,
    }));
    this.cues = ruMerged;
    this.chunks = buildChunks(this.cues, 12).map((c) => ({ ...c, windows: [] }));
    this.translatedChunks = new Set(this.chunks.map((c) => c.chunkIndex));
    this.overlay.setStatusHint('');
    this.setStatus('ready', 'Резервный перевод YouTube активен');
    this.renderCurrentSubtitle();
  }

  private abortOutOfWindowRequests(): void {
    if (!this.videoEl || this.chunks.length === 0) return;
    const currentTimeMs = Math.round(this.videoEl.currentTime * 1000);
    const playbackRate = this.videoEl.playbackRate || 1;
    const wanted = new Set(
      planChunksToTranslate({
        chunks: this.chunks,
        currentTimeMs,
        playbackRate,
        isPaused: false,
        translatedChunkIndices: new Set(),
        inFlightChunkIndices: new Set(),
      }),
    );

    for (const [chunkIdx, reqKey] of this.inFlightChunks.entries()) {
      if (!wanted.has(chunkIdx)) {
        this.inFlightChunks.delete(chunkIdx);
        void sendRuntimeMessage({ type: 'ABORT_CHUNK_REQUEST', requestKey: reqKey }).catch(
          () => {},
        );
      }
    }
  }

  private abortAllInFlight(): void {
    this.inFlightChunks.clear();
    void sendRuntimeMessage({
      type: 'ABORT_VIDEO_REQUESTS',
      videoId: this.currentVideoId ?? undefined,
    }).catch(() => {});
  }

  private startRenderLoop(): void {
    if (this.rafId !== null) return;
    const tick = () => {
      this.rafId = null;
      if (!this.settings.enabled || !this.currentVideoId) return;
      this.renderCurrentSubtitle();
      if (this.videoEl && !this.videoEl.paused) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopRenderLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private renderCurrentSubtitle(): void {
    const mode = this.settings.subtitleLang;
    if (!this.settings.enabled || !this.videoEl || this.cues.length === 0 || this.adShowingNow()) {
      this.pushSubtitle(null, mode);
      return;
    }

    const timeMs = Math.round(this.videoEl.currentTime * 1000);
    const cue = findActiveCue(this.cues, timeMs);
    if (!cue) {
      this.pushSubtitle(null, mode);
      return;
    }

    const enSegment = getTextSegmentAtTime(cue.text, cue.startMs, cue.endMs, timeMs);
    const ruSource = cue.translatedText?.trim() ?? '';
    const ruSegment = ruSource
      ? getTextSegmentAtTime(ruSource, cue.startMs, cue.endMs, timeMs)
      : null;

    const en = enSegment?.text ?? '';
    const ru = ruSegment?.text ?? '';

    if (!en && !ru) {
      this.pushSubtitle(null, mode);
      return;
    }

    this.pushSubtitle({ en, ru }, mode);
    this.overlay.setStatusHint('');
  }

  private setStatus(status: PlayerStatusKind, message: string): void {
    this.status = status;
    this.statusMessage = message;
    this.syncPlayerButton();
  }

  private syncPlayerButton(): void {
    const active = this.settings.enabled && this.status !== 'no_english_captions';
    this.playerBtn.update(active, this.status, this.statusMessage);
    this.playerMenu.syncFromState();
  }
}
