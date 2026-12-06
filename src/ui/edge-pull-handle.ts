import { FALLBACK_PALETTE, extractPalette, type VideoPalette } from '../lib/palette';

export interface EdgePullHandleCallbacks {
  getVideoId: () => string | null;
  isDrawerOpen: () => boolean;
  toggleDrawer: () => void;
  /** Returns a data:image/... URL for the video thumbnail, or null when unavailable. */
  fetchThumbnailDataUrl: (videoId: string) => Promise<string | null>;
}

const HANDLE_HOST_ID = 'babel-fish-edge-handle';
const PALETTE_CACHE_LIMIT = 24;
const WALL_WIDTH_PX = 148;

const HANDLE_CSS = `
:host {
  all: initial;
  font-family: "Roboto", "YouTube Noto", Arial, sans-serif;
}

.hidden {
  display: none !important;
}

.wrap {
  position: absolute;
  inset: 0;
  z-index: 67;
  pointer-events: none;
  overflow: hidden;
}

/* ===== Right-edge "breathing wall" (visible on hover/focus only) ===== */
.wall {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: ${WALL_WIDTH_PX}px;
  opacity: 0;
  transform: translateX(18px);
  transition: opacity 0.32s ease, transform 0.38s cubic-bezier(0.22, 1, 0.36, 1);
  -webkit-mask-image: linear-gradient(to left, #000 38%, rgba(0, 0, 0, 0.55) 68%, transparent 100%);
  mask-image: linear-gradient(to left, #000 38%, rgba(0, 0, 0, 0.55) 68%, transparent 100%);
}

.wrap.wall-on .wall {
  opacity: 1;
  transform: translateX(0);
}

.waves {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  filter: blur(11px) saturate(1.22);
  mix-blend-mode: screen;
}

.veil {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    to left,
    rgba(6, 6, 6, 0.42) 0%,
    rgba(6, 6, 6, 0.18) 45%,
    transparent 100%
  );
}

/* ===== Handle tab (the "pull" sticking out of the right wall) ===== */
.tab {
  pointer-events: auto;
  position: absolute;
  top: 68px;
  right: 0;
  width: 24px;
  height: 60px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-right: none;
  border-radius: 11px 0 0 11px;
  background: rgba(12, 12, 12, 0.6);
  backdrop-filter: blur(10px) saturate(1.1);
  -webkit-backdrop-filter: blur(10px) saturate(1.1);
  color: #f1f1f1;
  cursor: pointer;
  outline: none;
  box-shadow: -2px 2px 14px rgba(0, 0, 0, 0.35);
  transition: width 0.18s ease, background-color 0.18s ease, border-color 0.18s ease;
}

.tab:hover,
.tab:focus-visible {
  width: 34px;
  background: rgba(22, 22, 22, 0.82);
  border-color: rgba(255, 255, 255, 0.34);
}

.tab:active {
  background: rgba(30, 30, 30, 0.9);
}

.tab:focus-visible {
  box-shadow: -2px 2px 14px rgba(0, 0, 0, 0.35), 0 0 0 2px rgba(62, 166, 255, 0.75);
}

.tab-icon {
  width: 15px;
  height: 15px;
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.wrap[data-open="true"] .tab-icon {
  transform: rotate(180deg);
}

@media (prefers-reduced-motion: reduce) {
  .tab,
  .tab-icon,
  .wall {
    transition: none !important;
  }
}
`;

const HANDLE_MARKUP = `
  <div class="wrap" data-open="false">
    <div class="wall" aria-hidden="true">
      <canvas class="waves" width="72" height="288"></canvas>
      <div class="veil"></div>
    </div>
    <button type="button" class="tab" aria-label="Конспект и транскрипт" aria-expanded="false" title="Конспект и транскрипт">
      <svg class="tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M14.5 6l-6 6 6 6"/>
      </svg>
    </button>
  </div>
`;

/**
 * Fullscreen-only right-edge pull tab: reveals the summary/transcript drawer
 * and bathes the right "wall" in animated vertical waves derived from the
 * video's own thumbnail tones.
 */
export class EdgePullHandle {
  private callbacks: EdgePullHandleCallbacks;

  private host: HTMLDivElement | null = null;
  private wrap: HTMLElement | null = null;
  private tab: HTMLButtonElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private playerEl: HTMLElement | null = null;

  private palette: VideoPalette = { ...FALLBACK_PALETTE };
  private paletteCache = new Map<string, VideoPalette>();
  private paletteVideoId: string | null = null;
  private fetchingFor: string | null = null;

  private rafId: number | null = null;
  private hideTimer: number | null = null;
  private wallVisible = false;
  private frameStart = 0;
  private reduceMotion = false;
  private listenersBound = false;

  private onFullscreenChange = () => {
    this.applyVisibility();
    this.resizeCanvasToPlayer();
    void this.ensurePalette();
  };

  private onWindowResize = () => {
    this.resizeCanvasToPlayer();
  };

  constructor(callbacks: EdgePullHandleCallbacks) {
    this.callbacks = callbacks;
    try {
      this.reduceMotion =
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    } catch {
      this.reduceMotion = false;
    }
  }

  mount(playerEl: HTMLElement): void {
    this.playerEl = playerEl;
    if (this.host) {
      if (this.playerEl.contains(this.host)) {
        this.applyVisibility();
        return;
      }
      // Player DOM was replaced — rebuild
      this.host.remove();
      this.host = null;
      this.wrap = null;
      this.tab = null;
      this.canvas = null;
      this.ctx = null;
    }
    this.ensureMounted();
    if (!this.listenersBound) {
      document.addEventListener('fullscreenchange', this.onFullscreenChange);
      window.addEventListener('resize', this.onWindowResize);
      this.listenersBound = true;
    }
    this.applyVisibility();
    void this.ensurePalette();
  }

  unmount(): void {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    window.removeEventListener('resize', this.onWindowResize);
    this.listenersBound = false;
    this.stopLoop();
    this.host?.remove();
    this.host = null;
    this.playerEl = null;
    this.wrap = null;
    this.tab = null;
    this.canvas = null;
    this.ctx = null;
  }

  refreshOpenState(): void {
    const open = this.callbacks.isDrawerOpen();
    this.wrap?.setAttribute('data-open', open ? 'true' : 'false');
    this.tab?.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  private ensureMounted(): void {
    if (!this.playerEl) return;
    if (this.host && this.playerEl.contains(this.host)) {
      this.setWrapDisplay(this.isFullscreen());
      return;
    }

    this.playerEl.querySelector(`#${HANDLE_HOST_ID}`)?.remove();
    const host = document.createElement('div');
    host.id = HANDLE_HOST_ID;
    host.style.cssText = 'position:absolute;inset:0;z-index:67;pointer-events:none;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${HANDLE_CSS}</style>${HANDLE_MARKUP}`;
    this.playerEl.appendChild(host);

    this.host = host;
    this.wrap = shadow.querySelector<HTMLElement>('.wrap');
    this.tab = shadow.querySelector<HTMLButtonElement>('.tab');
    this.canvas = shadow.querySelector<HTMLCanvasElement>('.waves');
    this.ctx = this.canvas?.getContext('2d') ?? null;

    if (this.tab) {
      this.tab.addEventListener('pointerenter', () => this.showWall());
      this.tab.addEventListener('pointerleave', () => this.scheduleHideWall());
      this.tab.addEventListener('focus', () => this.showWall());
      this.tab.addEventListener('blur', () => this.scheduleHideWall(80));
      this.tab.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.toggleDrawer();
        // Let the drawer state settle, then reflect it on the tab chevron
        window.setTimeout(() => this.refreshOpenState(), 40);
      });
      // Keep YouTube from stealing the gesture stream
      for (const ev of ['mousedown', 'pointerdown', 'dblclick', 'wheel']) {
        this.tab.addEventListener(ev, (e) => e.stopPropagation());
      }
    }

    this.refreshOpenState();
    this.resizeCanvasToPlayer();
    this.setWrapDisplay(this.isFullscreen());
  }

  private isFullscreen(): boolean {
    return Boolean(document.fullscreenElement);
  }

  private applyVisibility(): void {
    const fullscreen = this.isFullscreen();
    this.setWrapDisplay(fullscreen);
    if (fullscreen) {
      this.refreshOpenState();
    } else {
      this.hideWallImmediate();
    }
  }

  private setWrapDisplay(show: boolean): void {
    if (this.host) {
      this.host.style.display = show ? 'block' : 'none';
    }
  }

  private resizeCanvasToPlayer(): void {
    if (!this.canvas || !this.playerEl) return;
    const height = Math.max(200, Math.floor(this.playerEl.clientHeight / 2));
    if (this.canvas.height !== height) {
      this.canvas.height = height;
      this.canvas.width = 72;
    }
  }

  private showWall(): void {
    if (!this.wallVisible) {
      this.wallVisible = true;
      this.wrap?.classList.add('wall-on');
      this.startLoop();
    }
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    void this.ensurePalette();
  }

  private scheduleHideWall(delayMs = 260): void {
    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hideWallImmediate(), delayMs);
  }

  private hideWallImmediate(): void {
    this.wallVisible = false;
    this.wrap?.classList.remove('wall-on');
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    // Fade out, then stop the render loop
    window.setTimeout(() => {
      if (!this.wallVisible) this.stopLoop();
    }, 380);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.reduceMotion) {
      if (this.reduceMotion) this.drawFrame(2.4); // single static crest pattern
      return;
    }
    this.frameStart = performance.now();
    const tick = (now: number) => {
      if (!this.wallVisible) {
        this.rafId = null;
        return;
      }
      this.drawFrame((now - this.frameStart) / 1000);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private drawFrame(t: number): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const W = canvas.width;
    const H = canvas.height;
    const { accent: A, deep: D, soft: S } = this.palette;

    ctx.clearRect(0, 0, W, H);

    for (let x = 0; x < W; x++) {
      const u = x / (W - 1); // 0 = inner edge → 1 = wall side

      // Two interfering sine fields — "vertical waves"
      const s1 = Math.sin(x * 0.152 + t * 1.18);
      const s2 = Math.sin(
        x * 0.056 - t * 0.66 + 1.55 * Math.sin(x * 0.084 + t * 0.44),
      );
      let v = 0.5 + 0.5 * (0.56 * s1 + 0.44 * s2);
      v = Math.pow(Math.max(0, Math.min(1, v)), 2.35); // sharper crests

      const edge = 0.1 + 0.9 * Math.pow(u, 1.55); // glow strongest at the wall
      const drift = 0.7 + 0.3 * Math.sin(t * 0.82 + x * 0.03);
      const alpha = Math.min(0.92, v * edge * drift * 1.08);
      if (alpha <= 0.015) continue;

      const m = v;
      const r = D.r + (S.r - D.r) * m * 0.6 + (A.r - D.r) * m * m * 0.78;
      const g = D.g + (S.g - D.g) * m * 0.6 + (A.g - D.g) * m * m * 0.78;
      const b = D.b + (S.b - D.b) * m * 0.6 + (A.b - D.b) * m * m * 0.78;

      ctx.fillStyle = `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${alpha})`;
      ctx.fillRect(x, 0, 1, H);
    }

    // Hot rim right at the wall
    const rim = ctx.createLinearGradient(W - 9, 0, W, 0);
    rim.addColorStop(0, 'rgba(0, 0, 0, 0)');
    rim.addColorStop(1, `rgba(${A.r | 0}, ${A.g | 0}, ${A.b | 0}, 0.4)`);
    ctx.fillStyle = rim;
    ctx.fillRect(W - 9, 0, 9, H);
  }

  /** Lazily loads + caches the palette for the current video thumbnail. */
  private async ensurePalette(): Promise<void> {
    const videoId = this.callbacks.getVideoId();
    if (!videoId) return;
    if (this.paletteVideoId === videoId) return;

    const cached = this.paletteCache.get(videoId);
    if (cached) {
      this.palette = cached;
      this.paletteVideoId = videoId;
      return;
    }
    if (this.fetchingFor === videoId) return;
    this.fetchingFor = videoId;

    try {
      const dataUrl = await this.callbacks.fetchThumbnailDataUrl(videoId);
      if (!dataUrl || this.callbacks.getVideoId() !== videoId) return;
      const palette = await decodePaletteFromDataUrl(dataUrl);
      if (!palette) return;

      if (this.paletteCache.size >= PALETTE_CACHE_LIMIT) {
        const oldest = this.paletteCache.keys().next().value;
        if (oldest) this.paletteCache.delete(oldest);
      }
      this.paletteCache.set(videoId, palette);
      this.palette = palette;
      this.paletteVideoId = videoId;
    } catch {
      // Keep fallback palette
    } finally {
      if (this.fetchingFor === videoId) this.fetchingFor = null;
    }
  }
}

/** Decodes a thumbnail data URL via canvas and extracts the palette. */
export function decodePaletteFromDataUrl(dataUrl: string): Promise<VideoPalette | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const width = 48;
        const height = Math.max(1, Math.round((img.height / Math.max(1, img.width)) * width));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const { data } = ctx.getImageData(0, 0, width, height);
        resolve(extractPalette(data, width, height));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}
