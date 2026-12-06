import { FALLBACK_PALETTE, extractPalette, type Rgb, type VideoPalette } from '../lib/palette';
import { DRAWER_HOST_ID } from './summary-panel';

const rgba = (c: Rgb, a: number): string =>
  `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Math.max(0, Math.min(1, a))})`;

const mixWhite = (c: Rgb, t: number): Rgb => ({
  r: c.r + (255 - c.r) * t,
  g: c.g + (255 - c.g) * t,
  b: c.b + (255 - c.b) * t,
});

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

.wrap {
  position: absolute;
  inset: 0;
  z-index: 67;
  pointer-events: none;
  overflow: hidden;
  --bf-accent: #ff8a5c;
  --bf-line: #ffc9ad;
  --bf-glow: rgba(255, 138, 92, 0.5);
  --bf-glow-soft: rgba(255, 138, 92, 0.28);
}

/* ===== Right-edge "breathing wall": vertical line waves (visible on hover/focus only) ===== */
.wall {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: ${WALL_WIDTH_PX}px;
  opacity: 0;
  transform: translateX(16px);
  transition: opacity 0.3s ease, transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
  -webkit-mask-image: linear-gradient(to left, #000 34%, rgba(0, 0, 0, 0.6) 66%, transparent 100%);
  mask-image: linear-gradient(to left, #000 34%, rgba(0, 0, 0, 0.6) 66%, transparent 100%);
}

.wrap.wall-on .wall {
  opacity: 1;
  transform: translateX(0);
}

.wrap[data-open="true"] .wall {
  opacity: 0 !important;
  transform: translateX(16px) !important;
}

.waves {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  filter: blur(1.6px) saturate(1.28);
  mix-blend-mode: screen;
}

.veil {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    to left,
    rgba(5, 5, 8, 0.4) 0%,
    rgba(5, 5, 8, 0.15) 45%,
    transparent 100%
  );
}

/* ===== Neon pull tab — three vertical "grip" lines, tuned to the video palette ===== */
.tab {
  pointer-events: auto;
  position: absolute;
  top: 72px;
  right: 0;
  width: 23px;
  height: 66px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--bf-glow-soft);
  border-right: none;
  border-radius: 12px 0 0 12px;
  background: linear-gradient(168deg, rgba(17, 18, 26, 0.78), rgba(7, 8, 13, 0.72));
  backdrop-filter: blur(9px) saturate(1.15);
  -webkit-backdrop-filter: blur(9px) saturate(1.15);
  color: var(--bf-accent);
  cursor: pointer;
  outline: none;
  box-shadow:
    -6px 0 22px -6px var(--bf-glow),
    inset 1px 0 0 rgba(255, 255, 255, 0.06),
    inset 0 0 14px rgba(0, 0, 0, 0.55);
  transition:
    width 0.2s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.25s ease,
    opacity 0.25s ease,
    transform 0.25s ease;
}

/* vertical "seam light" right at the wall */
.tab::after {
  content: "";
  position: absolute;
  top: 11px;
  bottom: 11px;
  right: 0;
  width: 2px;
  border-radius: 2px;
  background: linear-gradient(
    180deg,
    transparent 0%,
    var(--bf-accent) 28%,
    var(--bf-accent) 72%,
    transparent 100%
  );
  opacity: 0.9;
  pointer-events: none;
}

.tab:hover,
.tab:focus-visible {
  width: 32px;
  color: var(--bf-line);
  border-color: var(--bf-glow);
  box-shadow:
    -8px 0 30px -6px var(--bf-glow),
    0 0 18px -4px var(--bf-glow),
    inset 1px 0 0 rgba(255, 255, 255, 0.08),
    inset 0 0 16px rgba(0, 0, 0, 0.5);
}

.tab:active {
  width: 30px;
  color: #ffffff;
}

.tab:focus-visible {
  box-shadow:
    -8px 0 30px -6px var(--bf-glow),
    0 0 0 2px var(--bf-glow);
}

/* Panel is open — the same handle becomes the "slide away" affordance */
.icon-slide {
  display: none;
}

.wrap[data-open="true"] .icon-grip {
  display: none;
}

.wrap[data-open="true"] .icon-slide {
  display: block;
}

.wrap[data-open="true"] .tab {
  background: linear-gradient(168deg, rgba(30, 32, 46, 0.92), rgba(12, 13, 20, 0.88));
  border-color: var(--bf-glow);
}

.tab-icon {
  width: 15px;
  height: 15px;
  pointer-events: none;
  filter: drop-shadow(0 0 3px var(--bf-glow));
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
      <canvas class="waves" width="96" height="288"></canvas>
      <div class="veil"></div>
    </div>
    <button type="button" class="tab" aria-label="Открыть панель" aria-expanded="false" title="Открыть панель">
      <svg class="tab-icon icon-grip" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.05" stroke-linecap="round" aria-hidden="true">
        <path d="M7.5 9.2v5.6"/>
        <path d="M12 5.2v13.6"/>
        <path d="M16.5 9.2v5.6"/>
      </svg>
      <svg class="tab-icon icon-slide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8.5 7l5 5-5 5"/>
        <path d="M15.5 5.5v13"/>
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
    this.tab?.setAttribute('title', open ? 'Скрыть панель' : 'Открыть панель');
    this.tab?.setAttribute('aria-label', open ? 'Скрыть панель' : 'Открыть панель');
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
        this.applyPaletteVars(); // re-tint the drawer seam (the element may be freshly created)
        this.hideWallImmediate();
        // Let the drawer state settle, then reflect it on the tab
        window.setTimeout(() => this.refreshOpenState(), 40);
      });
      // Keep YouTube from stealing the gesture stream
      for (const ev of ['mousedown', 'pointerdown', 'dblclick', 'wheel']) {
        this.tab.addEventListener(ev, (e) => e.stopPropagation());
      }
    }

    this.refreshOpenState();
    this.resizeCanvasToPlayer();
    this.applyPaletteVars();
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
      this.canvas.width = 96;
    }
  }

  private showWall(): void {
    if (this.wrap?.dataset.open === 'true') return; // drawer open — tab hidden, no wall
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

    // Faint ambient backdrop so the lines sit in some atmosphere
    const bg = ctx.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0, rgba(D, 0));
    bg.addColorStop(0.52, rgba(D, 0.3));
    bg.addColorStop(1, rgba(D, 0.52));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Joy-Division-style vertical waveform lines — the "cyberpunk curtain"
    const LINES = 14;
    for (let li = 0; li < LINES; li++) {
      const u = li / (LINES - 1); // 0 inner → 1 wall side
      const baseX = W * (0.055 + 0.885 * u);
      const amp = 0.5 + 0.72 * Math.pow(u, 1.25);
      const alpha = 0.16 + 0.62 * Math.pow(u, 1.5);
      const phase = li * 0.62; // ripple propagates line-to-line like a wavefront

      ctx.beginPath();
      for (let y = -10; y <= H + 10; y += 5) {
        const w1 = Math.sin(y * 0.021 + t * 1.12 + phase);
        const w2 = Math.sin(
          y * 0.0093 - t * 0.6 + li * 1.3 + 1.7 * Math.sin(y * 0.006 + t * 0.36),
        );
        const w3 = 0.38 * Math.sin(y * 0.044 + t * 1.66 - li * 0.85);
        const x = baseX + (w1 * 7.2 + w2 * 12.5 + w3 * 3.1) * amp;
        if (y === -10) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      // Vertical gradient stroke: fade top/bottom, hot in the middle
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, rgba(S, alpha * 0.22));
      grad.addColorStop(0.34, rgba(A, alpha));
      grad.addColorStop(0.66, rgba(A, alpha));
      grad.addColorStop(1, rgba(S, alpha * 0.22));

      // Glow pass, then a thin hot core line
      ctx.shadowColor = rgba(A, 0.85);
      ctx.shadowBlur = 6.5;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = grad;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.lineWidth = 0.72;
      ctx.strokeStyle = rgba(mixWhite(A, 0.42), alpha * 0.95);
      ctx.stroke();
    }

    // Hot rim right at the seam
    const rim = ctx.createLinearGradient(W - 7, 0, W, 0);
    rim.addColorStop(0, 'rgba(0, 0, 0, 0)');
    rim.addColorStop(1, rgba(A, 0.5));
    ctx.fillStyle = rim;
    ctx.fillRect(W - 7, 0, 7, H);
  }

  private applyPaletteVars(): void {
    const { accent } = this.palette;
    const hot = mixWhite(accent, 0.4);
    if (this.wrap) {
      this.wrap.style.setProperty('--bf-accent', rgba(accent, 1));
      this.wrap.style.setProperty('--bf-line', rgba(hot, 1));
      this.wrap.style.setProperty('--bf-glow', rgba(accent, 0.55));
      this.wrap.style.setProperty('--bf-glow-soft', rgba(accent, 0.3));
    }
    // Tint the docked panel's seam with the same video tones
    const drawer = document.getElementById(DRAWER_HOST_ID);
    if (drawer) {
      drawer.style.setProperty('--bf-seam-a', rgba(mixWhite(accent, 0.1), 0.72));
      drawer.style.setProperty('--bf-seam-b', rgba(mixWhite(accent, 0.42), 0.92));
    }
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
      this.applyPaletteVars();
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
      this.applyPaletteVars();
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
