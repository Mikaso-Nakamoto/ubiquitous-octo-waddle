import {
  buildChunks,
  findChunkIndexForTime,
  getChunkSizeForProvider,
  planChunksToTranslate,
} from '../lib/chunk-planner';
import { findActiveCue, getActiveSubtitleSegment } from '../lib/cue-search';
import { parseTimedTextPayload } from '../lib/json3-parser';
import { mergeRawCuesIntoSentences } from '../lib/sentence-merger';
import {
  getModelKeyForSettings,
  loadSettings,
  saveSettings,
  subscribeSettings,
} from '../lib/storage';
import type { MergedCue, SubtitleChunk, VideoCaptionMeta } from '../types/captions';
import {
  BRIDGE_CHANNEL,
  type IsolatedToMainPayload,
  type MainToIsolatedMessage,
  type PlayerStatusKind,
  type RuntimeRequest,
  type TabVideoStatus,
  type TranslateChunkResponse,
} from '../types/messages';
import type { ExtensionSettings } from '../types/settings';
import { SubtitleOverlay } from '../ui/overlay';
import { PlayerToggleButton } from '../ui/player-button';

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
  private playerBtn = new PlayerToggleButton(() => void this.toggleEnabled());

  private currentVideoId: string | null = null;
  private currentVideoTitle = '';
  private currentMeta: VideoCaptionMeta | null = null;
  private capturedEnglishUrl: string | null = null;
  private capturedTrackKind = '';
  private trackKey = 'default';

  private cues: MergedCue[] = [];
  private chunks: SubtitleChunk[] = [];
  private translatedChunks = new Set<number>();
  private inFlightChunks = new Map<number, string>(); // chunkIndex -> requestKey
  private failedChunks = new Map<number, number>(); // chunkIndex -> retryCount
  private consecutiveRateLimits = 0;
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

  async init(): Promise<void> {
    this.settings = await loadSettings();
    this.overlay.setBgOpacity(this.settings.bgOpacity);

    subscribeSettings((next) => this.handleSettingsChanged(next));

    window.addEventListener('message', (e) => this.handleMainMessage(e));
    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
    window.addEventListener('yt-navigate-finish', () => this.onRouteChange());
    window.addEventListener('popstate', () => this.onRouteChange());

    // Guard for YouTube SPA transitions where yt-navigate-finish fires before DOM settles
    setInterval(() => {
      const vid = getWatchVideoId();
      if (vid !== this.currentVideoId) {
        this.onRouteChange();
      } else if (vid && this.playerEl && !document.contains(this.playerEl)) {
        this.attachToPlayer();
      } else if (vid && this.playerEl) {
        this.playerBtn.mount(this.playerEl);
      }
    }, 1500);

    // Respond to popup status queries
    browser.runtime.onMessage.addListener((msg: unknown) => {
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as { type?: string }).type === 'CONTENT_GET_STATUS'
      ) {
        return Promise.resolve(this.getStatusSnapshot());
      }
      return undefined;
    });

    this.onRouteChange();
  }

  private getStatusSnapshot(): TabVideoStatus {
    return {
      videoId: this.currentVideoId,
      videoTitle: this.currentVideoTitle,
      status: this.status,
      message: this.statusMessage,
      provider: this.settings.provider,
      resolvedModel: this.resolvedModel,
      translatedChunks: this.translatedChunks.size,
      totalChunks: this.chunks.length,
      playbackRate: this.videoEl?.playbackRate ?? 1,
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

    // Live opacity update
    this.overlay.setBgOpacity(next.bgOpacity);

    const providerChanged =
      prev.provider !== next.provider ||
      prev.lmstudio.baseUrl !== next.lmstudio.baseUrl ||
      prev.lmstudio.model !== next.lmstudio.model ||
      prev.openai.baseUrl !== next.openai.baseUrl ||
      prev.openai.model !== next.openai.model ||
      prev.openai.apiKey !== next.openai.apiKey ||
      prev.gemini.model !== next.gemini.model ||
      prev.gemini.apiKey !== next.gemini.apiKey;

    if (!this.currentVideoId) return;

    if (!next.enabled) {
      this.abortAllInFlight();
      this.overlay.setVisible(false);
      this.overlay.setNativeCaptionsHidden(false);
      this.overlay.setSubtitleText('');
      this.overlay.setStatusHint('');
      this.setStatus('disabled', 'Русские субтитры выключены');
      this.stopRenderLoop();
      return;
    }

    // Re-enabled from disabled state
    if (!prev.enabled && next.enabled) {
      this.overlay.setVisible(true);
      this.startRenderLoop();
      if (this.cues.length > 0) {
        this.overlay.setNativeCaptionsHidden(true);
        if (providerChanged) {
          void this.rebindChunksForCurrentProvider();
        } else {
          this.setStatus(
            this.translatedChunks.size > 0 ? 'ready' : 'translating',
            this.translatedChunks.size > 0 ? 'Русские субтитры активны' : 'Перевод...',
          );
          this.scheduleLookahead();
        }
      } else {
        this.requestEnglishTrack(true);
      }
      return;
    }

    if (providerChanged && this.cues.length > 0) {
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
      this.playerEl = null;
      return;
    }

    if (videoId === this.currentVideoId && this.playerEl && document.contains(this.playerEl)) {
      return;
    }

    this.resetVideoState();
    this.currentVideoId = videoId;
    this.sessionSeq++;

    this.attachToPlayer();

    if (this.settings.enabled) {
      this.overlay.setVisible(true);
      this.requestEnglishTrack(true);
      this.startRenderLoop();
    } else {
      this.overlay.setVisible(false);
      this.overlay.setNativeCaptionsHidden(false);
      this.setStatus('disabled', 'Русские субтитры выключены');
      // Still fetch metadata passively so button knows if EN captions exist
      this.requestEnglishTrack(false);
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
    this.capturedEnglishUrl = null;
    this.capturedTrackKind = '';
    this.trackKey = 'default';
    this.cues = [];
    this.chunks = [];
    this.translatedChunks.clear();
    this.inFlightChunks.clear();
    this.failedChunks.clear();
    this.consecutiveRateLimits = 0;
    this.usedYoutubeFallback = false;
    this.resolvedModel = undefined;
    this.pendingYoutubeFallbackReqId = null;
    this.pendingTranscriptReqId = null;
    this.overlay.setSubtitleText('');
    this.overlay.setStatusHint('');
    this.overlay.setNativeCaptionsHidden(false);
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

      this.attachVideoListeners(video);
      this.syncPlayerButton();
    };

    findAndMount();
  }

  private onVideoTimeUpdate = () => {
    this.renderCurrentSubtitle();
    if (this.settings.enabled && this.chunks.length > 0 && !this.usedYoutubeFallback) {
      this.scheduleLookahead();
    }
  };

  private onVideoSeeked = () => {
    this.renderCurrentSubtitle();
    if (!this.settings.enabled || this.chunks.length === 0 || this.usedYoutubeFallback) return;
    this.abortOutOfWindowRequests();
    this.scheduleLookahead();
  };

  private onVideoRateChange = () => {
    if (!this.videoEl) return;
    const rate = this.videoEl.playbackRate || 1;
    // Disable CSS fade transitions at >= 1.5x for razor-sharp subtitle switching
    this.overlay.setFastMode(rate >= 1.5);
    this.renderCurrentSubtitle();
    // Dynamically widen lookahead buffer without aborting currently translating chunks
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
    this.overlay.setFastMode((video.playbackRate || 1) >= 1.5);
  }

  private detachVideoListeners(): void {
    if (!this.videoEl) return;
    this.videoEl.removeEventListener('timeupdate', this.onVideoTimeUpdate);
    this.videoEl.removeEventListener('seeked', this.onVideoSeeked);
    this.videoEl.removeEventListener('ratechange', this.onVideoRateChange);
    this.videoEl.removeEventListener('play', this.onVideoPlay);
    this.videoEl.removeEventListener('pause', this.onVideoPause);
    this.videoEl = null;
  }

  private requestEnglishTrack(activatePlayerCaptions: boolean): void {
    if (!this.currentVideoId) return;
    const videoId = this.currentVideoId;
    const seq = this.sessionSeq;

    if (activatePlayerCaptions) {
      // Hide native YouTube captions BEFORE activating CC so native EN subtitles never flicker
      this.overlay.setNativeCaptionsHidden(true);
      this.setStatus('loading_track', 'Поиск английских субтитров...');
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
        // Fallback: try YouTube transcript endpoint / DOM panel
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
    // Ignore translated tracks or non-English tracks
    if (msg.tlang || !isEnglishLang(msg.lang)) return;

    // If we already loaded a manual English track, don't overwrite with ASR
    if (this.cues.length > 0 && this.capturedTrackKind !== 'asr' && msg.kind === 'asr') {
      return;
    }
    // If we already parsed the exact same track kind, skip duplicate
    if (this.cues.length > 0 && this.capturedTrackKind === msg.kind) {
      // Still update capturedEnglishUrl in case a fresher pot= URL arrived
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
    this.capturedTrackKind = msg.kind;
    this.trackKey = `${msg.lang}:${msg.kind || 'manual'}`;

    const merged = mergeRawCuesIntoSentences(rawCues);
    if (merged.length === 0) return;

    this.cues = merged;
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
          'Не удалось загрузить английские субтитры. Попробуйте включить CC и обновить.',
        );
      }
      return;
    }

    if (this.cues.length > 0) return;

    this.trackKey = 'en:transcript';
    this.cues = mergeRawCuesIntoSentences(msg.cues);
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
    this.usedYoutubeFallback = false;
    this.resolvedModel = undefined;

    for (const cue of this.cues) {
      cue.translatedText = undefined;
    }

    const chunkSize = getChunkSizeForProvider(this.settings.provider);
    this.chunks = buildChunks(this.cues, chunkSize);

    // Restore cached chunks from IndexedDB
    try {
      const cachedMap = await sendRuntimeMessage<Record<number, Record<number, string>>>({
        type: 'GET_CACHED_CHUNKS',
        videoId: this.currentVideoId,
        trackKey: this.trackKey,
        provider: this.settings.provider,
        modelKey: getModelKeyForSettings(this.settings),
      });

      if (this.sessionSeq !== seq) return;

      if (cachedMap && typeof cachedMap === 'object') {
        for (const [chunkIdxStr, translations] of Object.entries(cachedMap)) {
          const chunkIdx = Number(chunkIdxStr);
          const chunk = this.chunks[chunkIdx];
          if (!chunk || !translations) continue;
          let applied = 0;
          for (const cue of chunk.cues) {
            const tr = translations[cue.id];
            if (typeof tr === 'string' && tr.trim()) {
              cue.translatedText = tr;
              applied++;
            }
          }
          if (applied > 0) {
            this.translatedChunks.add(chunkIdx);
          }
        }
      }
    } catch {
      // Cache read error is non-fatal
    }

    if (!this.settings.enabled) return;

    this.overlay.setNativeCaptionsHidden(true);
    this.overlay.setVisible(true);
    this.renderCurrentSubtitle();
    this.scheduleLookahead();
  }

  private getMaxConcurrency(): number {
    // Local 8GB GPU (LM Studio) runs fastest with sequential batches (no KV-cache contention)
    return this.settings.provider === 'lmstudio' ? 1 : 2;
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
    for (const chunkIdx of plan) {
      if (this.inFlightChunks.size >= maxConc) break;
      const fails = this.failedChunks.get(chunkIdx) ?? 0;
      if (fails >= 3) continue;
      void this.translateChunk(chunkIdx);
    }

    // Update overlay loading pill only if the CURRENT chunk isn't translated yet
    const currentChunkIdx = findChunkIndexForTime(this.chunks, currentTimeMs);
    if (currentChunkIdx !== -1 && !this.translatedChunks.has(currentChunkIdx)) {
      if (this.inFlightChunks.has(currentChunkIdx)) {
        this.setStatus('translating', 'Перевод текущего фрагмента...');
        this.overlay.setStatusHint('Перевод...');
      }
    } else if (this.translatedChunks.size > 0) {
      this.overlay.setStatusHint('');
      this.setStatus('ready', 'Русские субтитры активны');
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

    // Gather up to 3 previous translated lines for natural LLM context continuity
    const previousContext: string[] = [];
    if (chunkIndex > 0) {
      const prevChunk = this.chunks[chunkIndex - 1];
      for (const c of prevChunk.cues.slice(-3)) {
        if (c.translatedText) previousContext.push(c.translatedText);
      }
    }

    try {
      const response = await sendRuntimeMessage<TranslateChunkResponse>({
        type: 'TRANSLATE_CHUNK',
        requestKey,
        videoId,
        trackKey: this.trackKey,
        videoTitle: this.currentVideoTitle,
        chunkIndex,
        items: chunk.cues.map((c) => ({ id: c.id, text: c.text })),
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
        for (const cue of chunk.cues) {
          const tr = response.translations[cue.id];
          if (typeof tr === 'string' && tr.trim()) {
            cue.translatedText = tr.trim();
          }
        }
        this.translatedChunks.add(chunkIndex);
        this.renderCurrentSubtitle();
      } else if (!response.aborted) {
        const nextFail = (this.failedChunks.get(chunkIndex) ?? 0) + 1;
        this.failedChunks.set(chunkIndex, nextFail);

        if (response.rateLimited && this.settings.provider === 'google') {
          this.consecutiveRateLimits++;
          if (this.consecutiveRateLimits >= 3) {
            this.handleGoogleRateLimitExceeded();
            return;
          }
        }

        this.setStatus('error', response.error);
        const currentTimeMs = Math.round((this.videoEl?.currentTime ?? 0) * 1000);
        if (findChunkIndexForTime(this.chunks, currentTimeMs) === chunkIndex) {
          this.overlay.setStatusHint(response.error.slice(0, 68));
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
    // Only attempt YouTube &tlang=ru fallback when the video actually supports RU auto-translate!
    // (For videos like Anthropic Academy where RU is absent / isTranslatable=false, skip futile request.)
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
    this.chunks = buildChunks(this.cues, 12);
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
    if (!this.settings.enabled || !this.videoEl || this.cues.length === 0) {
      this.overlay.setSubtitleText('');
      return;
    }

    const timeMs = Math.round(this.videoEl.currentTime * 1000);
    const cue = findActiveCue(this.cues, timeMs);
    if (!cue) {
      this.overlay.setSubtitleText('');
      return;
    }

    const active = getActiveSubtitleSegment(cue, timeMs);
    if (active) {
      this.overlay.setSubtitleText(active.text);
      this.overlay.setStatusHint('');
    } else {
      this.overlay.setSubtitleText('');
    }
  }

  private setStatus(status: PlayerStatusKind, message: string): void {
    this.status = status;
    this.statusMessage = message;
    this.syncPlayerButton();
  }

  private syncPlayerButton(): void {
    const active = this.settings.enabled && this.status !== 'no_english_captions';
    this.playerBtn.update(active, this.status, this.statusMessage);
  }
}
