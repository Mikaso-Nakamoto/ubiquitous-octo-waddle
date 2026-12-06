import { CINEMA_EDGE_GAP, CINEMA_PANEL_WIDTH, computeCinemaScale, pseudoRandom01 } from '../lib/cinema';
import { FALLBACK_PALETTE, extractPalette, type Rgb, type VideoPalette } from '../lib/palette';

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
  z-index: 1;
  pointer-events: none;
  overflow: hidden;
  --bf-accent: #ff8a5c;
  --bf-line: #ffc9ad;
  --bf-glow: rgba(255, 138, 92, 0.5);
  --bf-glow-soft: rgba(255, 138, 92, 0.28);
}

/* ===== Fullscreen perimeter frame (cinema mode only) ===== */
.perimeter {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  filter: blur(1.7px) saturate(1.3);
  mix-blend-mode: screen;
  opacity: 0;
  transition: opacity 0.5s ease;
}

.wrap[data-cinema="true"] .perimeter {
  opacity: 1;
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
  transition: opacity 0.5s ease 0.02s, transform 0.6s cubic-bezier(0.2, 0.7, 0.25, 1);
  -webkit-mask-image: linear-gradient(to left, #000 34%, rgba(0, 0, 0, 0.6) 66%, transparent 100%);
  mask-image: linear-gradient(to left, #000 34%, rgba(0, 0, 0, 0.6) 66%, transparent 100%);
}

.wrap.wall-on .wall {
  opacity: 1;
  transform: translateX(0);
}

.wrap[data-open="true"] .wall,
.wrap[data-cinema="true"] .wall {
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
    opacity 0.28s ease,
    transform 0.28s ease;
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

/* Panel is open — hide the pull tab (close via ✕ in the panel or Esc) */
.wrap[data-open="true"] .tab {
  opacity: 0;
  transform: translateX(12px);
  pointer-events: none;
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
  .wall,
  .perimeter {
    transition: none !important;
  }
}
`;

const HANDLE_MARKUP = `
  <div class="wrap" data-open="false" data-cinema="false">
    <canvas class="perimeter" width="480" height="270" aria-hidden="true"></canvas>
    <div class="wall" aria-hidden="true">
      <canvas class="waves" width="96" height="288"></canvas>
      <div class="veil"></div>
    </div>
    <button type="button" class="tab" aria-label="Конспект и транскрипт" aria-expanded="false" title="Конспект и транскрипт">
      <svg class="tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.05" stroke-linecap="round" aria-hidden="true">
        <path d="M7.5 9.2v5.6"/>
        <path d="M12 5.2v13.6"/>
        <path d="M16.5 9.2v5.6"/>
      </svg>
    </button>
  </div>
`;

interface SavedStyle {
  el: HTMLElement;
  prop: string;
  prev: string;
  had: boolean;
  priority: string;
}

/**
 * Fullscreen-only right-edge pull tab: reveals the summary/transcript panel.
 * Opening switches the fullscreen player into an experimental "cinema" stage:
 * the video shrinks toward the left edge, neon line waves frame the whole
 * screen perimeter, and the panel is docked to the right wall.
 */
export class EdgePullHandle {
  private callbacks: EdgePullHandleCallbacks;

  private host: HTMLDivElement | null = null;
  private wrap: HTMLElement | null = null;
  private tab: HTMLButtonElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private perimeter: HTMLCanvasElement | null = null;
  private pctx: CanvasRenderingContext2D | null = null;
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

  private cinema = false;
  private cinemaFadeStart = 0;
  private wallFadeStart = 0;
  private savedStyles: SavedStyle[] = [];

  private onFullscreenChange = () => {
    const fullscreen = Boolean(document.fullscreenElement);
    if (!fullscreen) {
      this.teardownCinema();
    }
    this.applyVisibility();
    this.resizeCanvases();
    void this.ensurePalette();
  };

  private onWindowResize = () => {
    this.resizeCanvases();
    if (this.cinema) this.reapplyCinemaScale();
  };

  private onKeyDownCapture = (e: KeyboardEvent) => {
    // Instantly tear cinema down when the panel closes via Esc
    if (e.key === 'Escape' && this.cinema) {
      window.setTimeout(() => this.refreshOpenState(), 80);
    }
  };

  private onDrawerClosed = () => {
    // Panel was closed from its own ✕ button — fold the cinema stage back
    if (this.cinema) {
      this.teardownCinema();
    }
    this.refreshOpenState();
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
      this.perimeter = null;
      this.pctx = null;
    }
    this.ensureMounted();
    if (!this.listenersBound) {
      document.addEventListener('fullscreenchange', this.onFullscreenChange);
      window.addEventListener('resize', this.onWindowResize);
      window.addEventListener('keydown', this.onKeyDownCapture, true);
      window.addEventListener('babel-fish:drawer-closed', this.onDrawerClosed);
      this.listenersBound = true;
    }
    this.applyVisibility();
    void this.ensurePalette();
  }

  unmount(): void {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('keydown', this.onKeyDownCapture, true);
    window.removeEventListener('babel-fish:drawer-closed', this.onDrawerClosed);
    this.listenersBound = false;
    this.stopLoop();
    this.teardownCinema();
    this.host?.remove();
    this.host = null;
    this.playerEl = null;
    this.wrap = null;
    this.tab = null;
    this.canvas = null;
    this.ctx = null;
    this.perimeter = null;
    this.pctx = null;
  }

  refreshOpenState(): void {
    const open = this.callbacks.isDrawerOpen();
    if (!open && this.cinema) {
      // Panel was closed externally (✕ / Esc) — fold the cinema stage back
      this.teardownCinema();
    }
    this.wrap?.setAttribute('data-open', open ? 'true' : 'false');
    this.tab?.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  /* ============================== Cinema stage ============================== */

  private saveStyle(el: HTMLElement, prop: string): void {
    this.savedStyles.push({
      el,
      prop,
      prev: el.style.getPropertyValue(prop),
      had: el.style.getPropertyValue(prop) !== '',
      priority: el.style.getPropertyPriority(prop),
    });
  }

  private setStyle(el: HTMLElement, prop: string, value: string): void {
    this.saveStyle(el, prop);
    el.style.setProperty(prop, value);
  }

  private setCinema(on: boolean): void {
    if (on === this.cinema) return;
    if (on) {
      const p = this.playerEl;
      if (!p) return;
      this.cinema = true;
      this.cinemaFadeStart = performance.now();
      this.applyCinemaStyles();
      this.wrap?.setAttribute('data-cinema', 'true');
      if (this.reduceMotion) this.drawPerimeter(3.1);
      this.startLoop();
    } else {
      this.teardownCinema();
    }
  }

  private teardownCinema(): void {
    if (!this.cinema && this.savedStyles.length === 0) return;
    this.cinema = false;
    for (let i = this.savedStyles.length - 1; i >= 0; i--) {
      const s = this.savedStyles[i];
      try {
        if (s.had) {
          s.el.style.setProperty(s.prop, s.prev, s.priority);
        } else {
          s.el.style.removeProperty(s.prop);
        }
      } catch {
        // Element may be gone
      }
    }
    this.savedStyles = [];
    this.wrap?.setAttribute('data-cinema', 'false');
    if (!this.wallVisible) this.stopLoop();
  }

  private applyCinemaStyles(): void {
    const p = this.playerEl;
    if (!p) return;
    const panelW = CINEMA_PANEL_WIDTH;
    const scale = computeCinemaScale(p.clientWidth, panelW);
    const accent = this.palette.accent;

    const video = p.querySelector<HTMLElement>('video.html5-main-video');
    if (video) {
      this.setStyle(video, 'transform', `scale(${scale})`);
      this.setStyle(video, 'transform-origin', '0% 50%');
      this.setStyle(video, 'border-radius', '14px');
      this.setStyle(
        video,
        'box-shadow',
        `0 0 74px -10px ${rgba(accent, 0.4)}, 0 8px 38px rgba(0, 0, 0, 0.65)`,
      );
    }
    const inset = `${panelW + CINEMA_EDGE_GAP}px`;
    for (const sel of [
      '.ytp-chrome-top',
      '.ytp-chrome-bottom',
      '.ytp-gradient-top',
      '.ytp-gradient-bottom',
    ]) {
      const el = p.querySelector<HTMLElement>(sel);
      if (el) this.setStyle(el, 'right', inset);
    }
    this.setStyle(
      p,
      'background',
      `radial-gradient(130% 135% at 28% 50%, ${rgba(accent, 0.1)} 0%, #060608 60%)`,
    );
  }

  private reapplyCinemaScale(): void {
    const p = this.playerEl;
    if (!p) return;
    const video = p.querySelector<HTMLElement>('video.html5-main-video');
    if (!video) return;
    const scale = computeCinemaScale(p.clientWidth, CINEMA_PANEL_WIDTH);
    video.style.setProperty('transform', `scale(${scale})`);
  }

  /* ============================== Wall & perimeter ============================== */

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

  private resizeCanvases(): void {
    if (!this.playerEl) return;
    if (this.canvas) {
      const height = Math.max(200, Math.floor(this.playerEl.clientHeight / 2));
      if (this.canvas.height !== height) {
        this.canvas.height = height;
        this.canvas.width = 96;
      }
    }
    if (this.perimeter) {
      const width = 480;
      const aspect =
        this.playerEl.clientHeight / Math.max(1, this.playerEl.clientWidth);
      const height = Math.max(150, Math.round(width * aspect));
      if (this.perimeter.width !== width || this.perimeter.height !== height) {
        this.perimeter.width = width;
        this.perimeter.height = height;
      }
    }
  }

  private showWall(): void {
    if (this.cinema) return; // perimeter is showing instead
    if (this.wrap?.dataset.open === 'true') return;
    if (!this.wallVisible) {
      this.wallVisible = true;
      this.wallFadeStart = performance.now();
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
    window.setTimeout(() => {
      if (!this.wallVisible && !this.cinema) this.stopLoop();
    }, 520);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.reduceMotion) {
      if (this.reduceMotion) {
        this.drawFrame(2.4);
        this.drawPerimeter(3.1);
      }
      return;
    }
    this.frameStart = performance.now();
    const tick = (now: number) => {
      if (!this.wallVisible && !this.cinema) {
        this.rafId = null;
        return;
      }
      const t = (now - this.frameStart) / 1000;
      if (this.wallVisible) this.drawFrame(t);
      if (this.cinema) this.drawPerimeter(t);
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

  private static easeOutCubic(x: number): number {
    const t = Math.max(0, Math.min(1, x));
    return 1 - Math.pow(1 - t, 3);
  }

  /** Vertical neon line-curtain used by the wall and every perimeter edge. */
  private strokeLineCurtain(
    ctx: CanvasRenderingContext2D,
    xStart: number,
    xEnd: number,
    length: number,
    t: number,
    opts: { lines: number; alphaMul: number; seed: number },
  ): void {
    const { lines, alphaMul, seed } = opts;
    const stripW = Math.max(1, xEnd - xStart);
    const ampScale = stripW / 96;
    const { accent: A, soft: S } = this.palette;

    for (let li = 0; li < lines; li++) {
      const u = lines === 1 ? 0.5 : li / (lines - 1);
      const baseX = xStart + stripW * (0.06 + 0.88 * u);
      const uAmp = 0.5 + 0.72 * Math.pow(u, 1.25);
      const jitter = 0.78 + 0.44 * pseudoRandom01(seed + li * 5.3 + 9.1);
      const alpha = (0.16 + 0.62 * Math.pow(u, 1.5)) * alphaMul * jitter;
      if (alpha <= 0.01) continue;
      const phase = li * 0.62 + seed * 2.4;

      // Per-line extents — some lines "break off" shorter/longer
      const topInset = length * (0.03 + 0.15 * pseudoRandom01(seed + li * 1.618));
      const botInset = length * (0.03 + 0.15 * pseudoRandom01(seed + 40 + li * 2.71));
      const y0 = -8 + topInset;
      const y1 = length + 8 - botInset;

      ctx.beginPath();
      for (let y = y0; y <= y1; y += 5) {
        const w1 = Math.sin(y * 0.021 + t * 1.12 + phase);
        const w2 = Math.sin(
          y * 0.0093 - t * 0.6 + li * 1.3 + phase * 0.5 + 1.7 * Math.sin(y * 0.006 + t * 0.36),
        );
        const w3 = 0.38 * Math.sin(y * 0.044 + t * 1.66 - li * 0.85 + seed);
        const x = baseX + (w1 * 7.2 + w2 * 12.5 + w3 * 3.1) * uAmp * ampScale;
        if (y === y0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      const grad = ctx.createLinearGradient(0, y0, 0, y1);
      grad.addColorStop(0, rgba(S, alpha * 0.22));
      grad.addColorStop(0.34, rgba(A, alpha));
      grad.addColorStop(0.66, rgba(A, alpha));
      grad.addColorStop(1, rgba(S, alpha * 0.22));

      ctx.shadowColor = rgba(A, 0.85);
      ctx.shadowBlur = 6.5;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = grad;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.lineWidth = 0.72;
      ctx.strokeStyle = rgba(mixWhite(A, 0.42), alpha * 0.95);
      ctx.stroke();
    }
  }

  private drawFrame(t: number): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const W = canvas.width;
    const H = canvas.height;
    const { accent: A, deep: D } = this.palette;
    const ease = EdgePullHandle.easeOutCubic((performance.now() - this.wallFadeStart) / 750);

    ctx.clearRect(0, 0, W, H);

    // Faint ambient backdrop so the lines sit in some atmosphere
    const bg = ctx.createLinearGradient(0, 0, W, 0);
    bg.addColorStop(0, rgba(D, 0));
    bg.addColorStop(0.52, rgba(D, 0.3 * ease));
    bg.addColorStop(1, rgba(D, 0.52 * ease));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    this.strokeLineCurtain(ctx, 0, W, H, t, { lines: 14, alphaMul: ease, seed: 1.7 });

    // Hot rim right at the seam
    const rim = ctx.createLinearGradient(W - 7, 0, W, 0);
    rim.addColorStop(0, 'rgba(0, 0, 0, 0)');
    rim.addColorStop(1, rgba(A, 0.5 * ease));
    ctx.fillStyle = rim;
    ctx.fillRect(W - 7, 0, 7, H);
  }

  private drawPerimeter(t: number): void {
    const ctx = this.pctx;
    const canvas = this.perimeter;
    if (!ctx || !canvas) return;

    const W = canvas.width;
    const H = canvas.height;
    const T = Math.max(26, Math.round(Math.min(W, H) * 0.17));
    const ease = EdgePullHandle.easeOutCubic((performance.now() - this.cinemaFadeStart) / 800);

    ctx.clearRect(0, 0, W, H);

    // TOP edge (lines run along X)
    ctx.save();
    ctx.translate(W, 0);
    ctx.rotate(Math.PI / 2);
    this.strokeLineCurtain(ctx, 0, T, W, t, { lines: 9, alphaMul: 0.52 * ease, seed: 3.1 });
    ctx.restore();

    // BOTTOM edge (lines run along X)
    ctx.save();
    ctx.translate(0, H);
    ctx.rotate(-Math.PI / 2);
    this.strokeLineCurtain(ctx, 0, T, W, t, { lines: 9, alphaMul: 0.47 * ease, seed: 8.4 });
    ctx.restore();

    // LEFT edge (video hugs here)
    this.strokeLineCurtain(ctx, 0, T, H, t, { lines: 8, alphaMul: 0.62 * ease, seed: 5.9 });

    // RIGHT edge (ambient glow behind the docked panel)
    this.strokeLineCurtain(ctx, W - T, W, H, t, { lines: 8, alphaMul: 0.34 * ease, seed: 11.3 });
  }

  private applyPaletteVars(): void {
    if (!this.wrap) return;
    const { accent } = this.palette;
    const hot = mixWhite(accent, 0.4);
    this.wrap.style.setProperty('--bf-accent', rgba(accent, 1));
    this.wrap.style.setProperty('--bf-line', rgba(hot, 1));
    this.wrap.style.setProperty('--bf-glow', rgba(accent, 0.55));
    this.wrap.style.setProperty('--bf-glow-soft', rgba(accent, 0.3));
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

  private ensureMounted(): void {
    if (!this.playerEl) return;
    if (this.host && this.playerEl.contains(this.host)) {
      this.setWrapDisplay(this.isFullscreen());
      return;
    }

    this.playerEl.querySelector(`#${HANDLE_HOST_ID}`)?.remove();
    const host = document.createElement('div');
    host.id = HANDLE_HOST_ID;
    // Below the drawer host (z-index 66) so the perimeter glows behind the panel
    host.style.cssText = 'position:absolute;inset:0;z-index:65;pointer-events:none;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${HANDLE_CSS}</style>${HANDLE_MARKUP}`;
    this.playerEl.appendChild(host);

    this.host = host;
    this.wrap = shadow.querySelector<HTMLElement>('.wrap');
    this.tab = shadow.querySelector<HTMLButtonElement>('.tab');
    this.canvas = shadow.querySelector<HTMLCanvasElement>('.waves');
    this.ctx = this.canvas?.getContext('2d') ?? null;
    this.perimeter = shadow.querySelector<HTMLCanvasElement>('.perimeter');
    this.pctx = this.perimeter?.getContext('2d') ?? null;

    if (this.tab) {
      this.tab.addEventListener('pointerenter', () => this.showWall());
      this.tab.addEventListener('pointerleave', () => this.scheduleHideWall());
      this.tab.addEventListener('focus', () => this.showWall());
      this.tab.addEventListener('blur', () => this.scheduleHideWall(80));
      this.tab.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = !this.cinema;
        this.setCinema(next);
        this.callbacks.toggleDrawer();
        this.hideWallImmediate();
        this.refreshOpenState();
      });
      for (const ev of ['mousedown', 'pointerdown', 'dblclick', 'wheel']) {
        this.tab.addEventListener(ev, (e) => e.stopPropagation());
      }
    }

    this.refreshOpenState();
    this.resizeCanvases();
    this.applyPaletteVars();
    this.setWrapDisplay(this.isFullscreen());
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
