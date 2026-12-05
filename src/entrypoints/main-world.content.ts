import type { CaptionTrackInfo, VideoCaptionMeta } from '../types/captions';
import {
  BRIDGE_CHANNEL,
  type IsolatedToMainMessage,
  type MainToIsolatedPayload,
} from '../types/messages';

interface CapturedTrackPayload {
  videoId: string;
  url: string;
  lang: string;
  kind: string;
  tlang: string;
  body: string;
  capturedAt: number;
}

interface YouTubePlayerElement extends HTMLElement {
  getPlayerResponse?: () => YouTubePlayerResponse | undefined;
  loadModule?: (moduleName: string) => void;
  setOption?: (moduleName: string, option: string, value: unknown) => void;
  getOption?: (moduleName: string, option: string) => unknown;
}

interface YouTubePlayerResponse {
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Array<{
        baseUrl?: string;
        vssId?: string;
        languageCode?: string;
        kind?: string;
        isTranslatable?: boolean;
        name?: { simpleText?: string; runs?: Array<{ text?: string }> };
      }>;
      translationLanguages?: Array<{
        languageCode?: string;
      }>;
    };
  };
}

function postToIsolated(msg: MainToIsolatedPayload): void {
  window.postMessage(
    {
      ...msg,
      channel: BRIDGE_CHANNEL,
      direction: 'main-to-isolated',
    },
    '*',
  );
}

function isEnglishLang(lang: string): boolean {
  const lower = lang.toLowerCase();
  return lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_');
}

function extractTrackName(raw: {
  simpleText?: string;
  runs?: Array<{ text?: string }>;
}): string {
  if (raw?.simpleText) return raw.simpleText;
  if (Array.isArray(raw?.runs)) {
    return raw.runs.map((r) => r.text ?? '').join('');
  }
  return '';
}

function parseTimedTextUrl(rawUrl: string): {
  videoId: string;
  lang: string;
  kind: string;
  tlang: string;
  hasPot: boolean;
} | null {
  try {
    const url = new URL(rawUrl, location.origin);
    if (!url.pathname.includes('/api/timedtext')) return null;
    return {
      videoId: url.searchParams.get('v') ?? '',
      lang: url.searchParams.get('lang') ?? '',
      kind: url.searchParams.get('kind') ?? '',
      tlang: url.searchParams.get('tlang') ?? '',
      hasPot: Boolean(url.searchParams.get('pot')),
    };
  } catch {
    return null;
  }
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    // Guard against duplicate injection
    const w = window as unknown as Record<string, unknown>;
    if (w.__YT_RU_SUBS_MAIN_INIT__) return;
    w.__YT_RU_SUBS_MAIN_INIT__ = true;

    const capturedByVideo = new Map<string, CapturedTrackPayload[]>();

    const recordCapture = (url: string, body: string) => {
      const info = parseTimedTextUrl(url);
      if (!info || !info.videoId) return;
      if (!body || body.trim().length === 0) return;

      const entry: CapturedTrackPayload = {
        videoId: info.videoId,
        url,
        lang: info.lang,
        kind: info.kind,
        tlang: info.tlang,
        body,
        capturedAt: Date.now(),
      };

      const list = capturedByVideo.get(info.videoId) ?? [];
      // Keep latest capture per (lang, kind, tlang)
      const filtered = list.filter(
        (x) => !(x.lang === entry.lang && x.kind === entry.kind && x.tlang === entry.tlang),
      );
      filtered.push(entry);
      capturedByVideo.set(info.videoId, filtered);

      // Keep memory bounded
      if (capturedByVideo.size > 15) {
        const oldestKey = capturedByVideo.keys().next().value;
        if (oldestKey) capturedByVideo.delete(oldestKey);
      }

      postToIsolated({
        type: 'TIMEDTEXT_CAPTURED',
        videoId: entry.videoId,
        url: entry.url,
        lang: entry.lang,
        kind: entry.kind,
        tlang: entry.tlang,
        body: entry.body,
      });
    };

    // 1. Hook window.fetch passively to capture player's own authenticated timedtext requests (with pot=)
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function patchedFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      const response = await originalFetch(input, init);

      if (url && url.includes('/api/timedtext')) {
        try {
          const cloned = response.clone();
          cloned
            .text()
            .then((text) => recordCapture(url, text))
            .catch(() => {});
        } catch {
          // Ignore clone issues
        }
      }

      return response;
    };

    // 2. Hook XMLHttpRequest passively (YouTube player frequently uses XHR for /api/timedtext)
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function patchedOpen(
      this: XMLHttpRequest & { __ytRuUrl?: string },
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      this.__ytRuUrl = typeof url === 'string' ? url : url.href;
      return origOpen.call(
        this,
        method,
        url,
        async ?? true,
        username ?? null,
        password ?? null,
      );
    };

    XMLHttpRequest.prototype.send = function patchedSend(
      this: XMLHttpRequest & { __ytRuUrl?: string },
      body?: Document | XMLHttpRequestBodyInit | null,
    ) {
      const reqUrl = this.__ytRuUrl;
      if (reqUrl && reqUrl.includes('/api/timedtext')) {
        this.addEventListener(
          'load',
          () => {
            try {
              if (this.status >= 200 && this.status < 300) {
                const text =
                  typeof this.responseText === 'string' ? this.responseText : '';
                recordCapture(reqUrl, text);
              }
            } catch {
              // Ignore non-text responseType errors
            }
          },
          { once: true },
        );
      }
      return origSend.call(this, body ?? null);
    };

    function getPlayerElement(): YouTubePlayerElement | null {
      return document.getElementById('movie_player') as YouTubePlayerElement | null;
    }

    function getPlayerResponseForVideo(videoId: string): YouTubePlayerResponse | null {
      const player = getPlayerElement();
      try {
        const pr = player?.getPlayerResponse?.();
        if (pr?.videoDetails?.videoId === videoId) {
          return pr;
        }
      } catch {
        // Ignore
      }

      const initial = w.ytInitialPlayerResponse as YouTubePlayerResponse | undefined;
      if (initial?.videoDetails?.videoId === videoId) {
        return initial;
      }

      return null;
    }

    function extractVideoMeta(videoId: string): VideoCaptionMeta {
      const pr = getPlayerResponseForVideo(videoId);
      const videoTitle =
        pr?.videoDetails?.title ||
        document.title.replace(/\s*-\s*YouTube\s*$/i, '').trim() ||
        '';
      const channelName =
        pr?.videoDetails?.author ||
        document
          .querySelector<HTMLElement>('ytd-channel-name a, #owner #channel-name a')
          ?.textContent?.trim() ||
        '';

      const renderer = pr?.captions?.playerCaptionsTracklistRenderer;
      const tracks = renderer?.captionTracks ?? [];
      const translationLangs = renderer?.translationLanguages ?? [];

      const normalized: CaptionTrackInfo[] = tracks
        .filter((t) => Boolean(t.baseUrl && t.languageCode))
        .map((t) => ({
          baseUrl: t.baseUrl!,
          vssId: t.vssId ?? '',
          languageCode: t.languageCode!,
          kind: t.kind,
          isTranslatable: Boolean(t.isTranslatable),
          name: extractTrackName(t.name ?? {}),
        }));

      const englishTracks = normalized.filter((t) => isEnglishLang(t.languageCode));
      // Prefer manual English captions (better punctuation & technical terms) over ASR
      const englishTrack =
        englishTracks.find((t) => t.kind !== 'asr') ?? englishTracks[0] ?? null;

      const hasRuInTranslationList = translationLangs.some(
        (l) => l.languageCode?.toLowerCase() === 'ru',
      );
      const supportsYoutubeRuAutoTranslate = Boolean(
        englishTrack?.isTranslatable && hasRuInTranslationList,
      );

      return {
        videoId,
        videoTitle,
        channelName,
        englishTrack,
        supportsYoutubeRuAutoTranslate,
      };
    }

    function findBestCapturedEnglish(videoId: string): CapturedTrackPayload | null {
      const list = capturedByVideo.get(videoId) ?? [];
      const eng = list.filter((c) => isEnglishLang(c.lang) && !c.tlang);
      if (eng.length === 0) return null;
      return eng.find((c) => c.kind !== 'asr') ?? eng[eng.length - 1];
    }

    function findResourceTimingEnglishUrl(videoId: string): string | null {
      try {
        const entries = performance.getEntriesByType('resource');
        for (let i = entries.length - 1; i >= 0; i--) {
          const name = entries[i].name;
          if (!name.includes('/api/timedtext')) continue;
          const parsed = parseTimedTextUrl(name);
          if (
            parsed &&
            parsed.videoId === videoId &&
            isEnglishLang(parsed.lang) &&
            !parsed.tlang
          ) {
            return name;
          }
        }
      } catch {
        // Ignore
      }
      return null;
    }

    async function fetchAsJson3(rawUrl: string): Promise<string | null> {
      try {
        const url = new URL(rawUrl, location.origin);
        url.searchParams.set('fmt', 'json3');
        const res = await originalFetch(url.toString(), { credentials: 'include' });
        if (!res.ok) return null;
        const text = await res.text();
        return text.trim().length > 0 ? text : null;
      } catch {
        return null;
      }
    }

    async function handlePrepareEnglishTrack(
      videoId: string,
      activatePlayerCaptions: boolean,
    ): Promise<void> {
      // Wait briefly if movie_player / playerResponse hasn't switched to the new videoId yet
      let meta = extractVideoMeta(videoId);
      if (!meta.englishTrack) {
        for (let attempt = 0; attempt < 12; attempt++) {
          await new Promise((r) => setTimeout(r, 250));
          meta = extractVideoMeta(videoId);
          if (meta.englishTrack || getPlayerResponseForVideo(videoId)) {
            break;
          }
        }
      }

      postToIsolated({ type: 'TRACK_META_READY', meta });

      if (!meta.englishTrack || !activatePlayerCaptions) {
        return;
      }

      // 1. Already captured in our fetch/XHR hook? Emit immediately!
      const already = findBestCapturedEnglish(videoId);
      if (already) {
        postToIsolated({
          type: 'TIMEDTEXT_CAPTURED',
          videoId: already.videoId,
          url: already.url,
          lang: already.lang,
          kind: already.kind,
          tlang: already.tlang,
          body: already.body,
        });
        return;
      }

      // 2. Check Performance Resource Timing for a previously loaded pot= URL
      const timedUrl = findResourceTimingEnglishUrl(videoId);
      if (timedUrl) {
        const body = await fetchAsJson3(timedUrl);
        if (body) {
          recordCapture(timedUrl, body);
          return;
        }
      }

      // 3. Trigger YouTube player's own caption loader so it attaches a real PO token (pot=)
      const player = getPlayerElement();
      const track = meta.englishTrack;

      if (player) {
        try {
          player.loadModule?.('captions');
          player.setOption?.('captions', 'track', {
            languageCode: track.languageCode,
            vssId: track.vssId,
          });
        } catch {
          // Fallback below
        }

        // Wait up to 900ms for player to issue authenticated timedtext request
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 150));
          if (findBestCapturedEnglish(videoId)) return;
        }

        // If player had captions off OR already on (e.g., extension reload / pre-enabled CC),
        // force a clean toggle so YouTube issues a fresh authenticated /api/timedtext request.
        const ccBtn = player.querySelector<HTMLButtonElement>('.ytp-subtitles-button');
        if (ccBtn) {
          if (ccBtn.getAttribute('aria-pressed') === 'true') {
            try {
              player.setOption?.('captions', 'track', {});
            } catch {
              // Ignore
            }
            ccBtn.click();
            await new Promise((r) => setTimeout(r, 120));
            ccBtn.click();
          } else {
            ccBtn.click();
          }

          try {
            player.setOption?.('captions', 'track', {
              languageCode: track.languageCode,
              vssId: track.vssId,
            });
          } catch {
            // Ignore
          }
        }

        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 150));
          if (findBestCapturedEnglish(videoId)) return;
        }
      }

      // 4. Direct baseUrl fetch ONLY when not gated by exp=xpe (or as last-chance attempt)
      if (!track.baseUrl.includes('exp=xpe')) {
        const body = await fetchAsJson3(track.baseUrl);
        if (body) {
          recordCapture(track.baseUrl, body);
          return;
        }
      }
    }

    async function handleYoutubeRuFallback(
      requestId: string,
      capturedEnglishUrl: string,
    ): Promise<void> {
      try {
        const url = new URL(capturedEnglishUrl, location.origin);
        url.searchParams.set('tlang', 'ru');
        url.searchParams.set('fmt', 'json3');
        const res = await originalFetch(url.toString(), { credentials: 'include' });
        if (!res.ok) {
          postToIsolated({
            type: 'FALLBACK_RU_TIMEDTEXT',
            requestId,
            ok: false,
            error: `YouTube tlang=ru HTTP ${res.status}`,
          });
          return;
        }
        const body = await res.text();
        if (!body.trim()) {
          postToIsolated({
            type: 'FALLBACK_RU_TIMEDTEXT',
            requestId,
            ok: false,
            error: 'Пустой ответ YouTube tlang=ru',
          });
          return;
        }
        postToIsolated({
          type: 'FALLBACK_RU_TIMEDTEXT',
          requestId,
          ok: true,
          body,
        });
      } catch (err) {
        postToIsolated({
          type: 'FALLBACK_RU_TIMEDTEXT',
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : 'Ошибка fallback YouTube',
        });
      }
    }

    async function handleTranscriptFallback(
      requestId: string,
      videoId: string,
    ): Promise<void> {
      try {
        // Attempt to read rendered transcript segments if panel is present or via InnerTube
        const ytcfg = w.ytcfg as { get?: (k: string) => unknown } | undefined;
        const apiKey = ytcfg?.get?.('INNERTUBE_API_KEY');
        const context = ytcfg?.get?.('INNERTUBE_CONTEXT');

        // Look for getTranscriptEndpoint params in ytInitialData
        const initialData = w.ytInitialData;
        const params = findTranscriptParams(initialData);

        if (typeof apiKey === 'string' && context && params) {
          const res = await originalFetch(
            `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({ context, params }),
            },
          );
          if (res.ok) {
            const json = await res.json();
            const cues = extractCuesFromTranscriptResponse(json);
            if (cues.length > 0) {
              postToIsolated({
                type: 'TRANSCRIPT_FALLBACK_RESULT',
                requestId,
                ok: true,
                cues,
              });
              return;
            }
          }
        }

        // Check DOM transcript segments if user already opened "Show transcript"
        const domCues = extractCuesFromTranscriptDom();
        if (domCues.length > 0) {
          postToIsolated({
            type: 'TRANSCRIPT_FALLBACK_RESULT',
            requestId,
            ok: true,
            cues: domCues,
          });
          return;
        }

        postToIsolated({
          type: 'TRANSCRIPT_FALLBACK_RESULT',
          requestId,
          ok: false,
          error: `Не удалось получить расшифровку для ${videoId}`,
        });
      } catch (err) {
        postToIsolated({
          type: 'TRANSCRIPT_FALLBACK_RESULT',
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : 'Ошибка transcript fallback',
        });
      }
    }

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as IsolatedToMainMessage | undefined;
      if (!data || data.channel !== BRIDGE_CHANNEL || data.direction !== 'isolated-to-main') {
        return;
      }

      switch (data.type) {
        case 'PREPARE_ENGLISH_TRACK':
          void handlePrepareEnglishTrack(data.videoId, data.activatePlayerCaptions);
          break;
        case 'FETCH_YOUTUBE_RU_FALLBACK':
          void handleYoutubeRuFallback(data.requestId, data.capturedEnglishUrl);
          break;
        case 'FETCH_TRANSCRIPT_FALLBACK':
          void handleTranscriptFallback(data.requestId, data.videoId);
          break;
      }
    });
  },
});

function findTranscriptParams(obj: unknown, depth = 0): string | null {
  if (!obj || typeof obj !== 'object' || depth > 14) return null;
  const rec = obj as Record<string, unknown>;
  if (rec.getTranscriptEndpoint && typeof rec.getTranscriptEndpoint === 'object') {
    const ep = rec.getTranscriptEndpoint as Record<string, unknown>;
    if (typeof ep.params === 'string' && ep.params.length > 0) {
      return ep.params;
    }
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findTranscriptParams(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const val of Object.values(rec)) {
    const found = findTranscriptParams(val, depth + 1);
    if (found) return found;
  }
  return null;
}

function extractCuesFromTranscriptResponse(
  json: unknown,
): Array<{ startMs: number; endMs: number; text: string }> {
  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 16) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec.transcriptSegmentRenderer && typeof rec.transcriptSegmentRenderer === 'object') {
      const seg = rec.transcriptSegmentRenderer as Record<string, unknown>;
      const startMs = Number(seg.startMs);
      const endMs = Number(seg.endMs);
      const snippet = seg.snippet as { runs?: Array<{ text?: string }> } | undefined;
      const text = (snippet?.runs ?? [])
        .map((r) => r.text ?? '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (Number.isFinite(startMs) && text) {
        cues.push({
          startMs,
          endMs: Number.isFinite(endMs) && endMs > startMs ? endMs : startMs + 3000,
          text,
        });
      }
      return;
    }
    for (const val of Object.values(rec)) walk(val, depth + 1);
  };

  walk(json, 0);
  return cues;
}

function extractCuesFromTranscriptDom(): Array<{ startMs: number; endMs: number; text: string }> {
  const nodes = document.querySelectorAll('ytd-transcript-segment-renderer');
  if (nodes.length === 0) return [];
  const raw: Array<{ startMs: number; text: string }> = [];

  nodes.forEach((node) => {
    const ts = node.querySelector('.segment-timestamp')?.textContent?.trim() ?? '';
    const text =
      node
        .querySelector('.segment-text')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim() ?? '';
    const startMs = parseTimestampMs(ts);
    if (startMs !== null && text) {
      raw.push({ startMs, text });
    }
  });

  return raw.map((item, i) => ({
    startMs: item.startMs,
    endMs: i + 1 < raw.length ? Math.max(item.startMs + 500, raw[i + 1].startMs) : item.startMs + 4000,
    text: item.text,
  }));
}

function parseTimestampMs(ts: string): number | null {
  const parts = ts.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return null;
}
