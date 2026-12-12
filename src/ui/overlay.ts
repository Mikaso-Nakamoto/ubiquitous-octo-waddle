import type { SubtitleLang, SubtitlePosition } from '../types/settings';

const NATIVE_HIDE_STYLE_ID = 'yt-ru-subs-native-hide-style';
const NATIVE_HIDE_CLASS = 'yt-ru-hide-native-cc';

export function ensureNativeHideStyleInjected(): void {
  if (document.getElementById(NATIVE_HIDE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = NATIVE_HIDE_STYLE_ID;
  style.textContent = `
    .${NATIVE_HIDE_CLASS} .ytp-caption-window-container,
    .${NATIVE_HIDE_CLASS} .caption-window {
      display: none !important;
      opacity: 0 !important;
      visibility: hidden !important;
      pointer-events: none !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

export class SubtitleOverlay {
  private playerEl: HTMLElement | null = null;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private wrapEl: HTMLDivElement | null = null;
  private cueBoxEl: HTMLDivElement | null = null;
  private statusPillEl: HTMLDivElement | null = null;
  private classObserver: MutationObserver | null = null;

  private bgOpacity = 0.75;
  private visible = false;
  /** В PiP DOM-оверлей не виден — кадр живёт в отдельном окне; субтитры там даёт PipCueTrack */
  private pipMode = false;
  private fastMode = false;
  private currentText = '';
  private currentStatusText = '';
  private isAdPlaying = false;
  private resetChipEl: HTMLButtonElement | null = null;
  private cueEnEl: HTMLDivElement | null = null;
  private cueRuEl: HTMLDivElement | null = null;
  private position: SubtitlePosition | null = null;
  /** Fired whenever the user finishes dragging / resets the subtitle block */
  onPositionChange: ((pos: SubtitlePosition | null) => void) | null = null;
  private drag: {
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    moved: boolean;
  } | null = null;

  mount(playerEl: HTMLElement): void {
    ensureNativeHideStyleInjected();

    if (this.playerEl === playerEl && this.hostEl && playerEl.contains(this.hostEl)) {
      return;
    }

    this.unmount();
    this.playerEl = playerEl;

    const host = document.createElement('div');
    host.dataset.ytRuSubsOverlay = 'true';
    host.style.cssText = [
      'position: absolute',
      'inset: 0',
      'z-index: 35',
      'pointer-events: none',
      'user-select: none',
      '-webkit-user-select: none',
      'overflow: hidden',
      'container-type: inline-size',
    ].join(';');

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          --bg-opacity: ${this.bgOpacity};
          --bottom-offset: 4.5%;
        }
        .wrap {
          position: absolute;
          left: 4%;
          right: 4%;
          bottom: var(--bottom-offset);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-end;
          gap: 6px;
          pointer-events: none;
          user-select: none;
          transition: bottom 160ms ease-out;
        }
        .wrap.controls-visible {
          bottom: 72px;
        }
        .wrap.hidden {
          display: none;
        }
        .cue {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 2px;
          width: fit-content;
          max-width: min(82%, 860px);
          padding: 0.22em 0.5em;
          border-radius: 4px;
          background-color: rgba(8, 8, 8, var(--bg-opacity));
          color: #ffffff;
          font-family: "YouTube Noto", "Roboto", Arial, Helvetica, sans-serif;
          font-size: clamp(15px, 2.25cqw, 30px);
          font-weight: 400;
          line-height: 1.34;
          text-align: center;
          white-space: pre-wrap;
          word-break: break-word;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
          opacity: 0;
          transition: opacity 80ms ease-out;
          box-sizing: border-box;
        }
        .cue {
          pointer-events: auto;
          cursor: grab;
          touch-action: none;
        }
        .cue.dragging {
          cursor: grabbing;
        }
        .cue-line {
          display: none;
        }
        .cue[data-mode="ru"] .cue-ru,
        .cue[data-mode="en"] .cue-en,
        .cue[data-mode="both"] .cue-en,
        .cue[data-mode="both"] .cue-ru {
          display: block;
        }
        .cue-en {
          color: rgba(255, 255, 255, 0.68);
          font-size: 0.82em;
          line-height: 1.28;
          letter-spacing: 0.01em;
        }
        /* Parallel mode stays compact so two languages never dominate the frame */
        .cue[data-mode="both"] {
          font-size: clamp(13px, 1.55cqw, 21px);
          line-height: 1.28;
          padding: 0.26em 0.62em;
        }
        .cue[data-mode="both"] .cue-ru {
          margin-top: 2px;
        }
        /* EN is the primary line only in EN-only mode */
        .cue[data-mode="en"] .cue-en {
          color: #ffffff;
          font-size: 1em;
          letter-spacing: normal;
        }
        .cue-line.empty {
          display: none !important;
        }
        .wrap.custom-pos {
          bottom: auto;
          right: auto;
          width: max-content;
          max-width: 96%;
          transform: translate(-50%, -50%);
          transition: none;
        }
        .wrap.custom-pos .cue {
          max-width: min(86cqw, 860px);
        }
        .reset-chip {
          display: none;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 999px;
          background: rgba(16, 16, 18, 0.82);
          backdrop-filter: blur(6px);
          color: rgba(255, 255, 255, 0.85);
          font-family: "YouTube Noto", "Roboto", Arial, Helvetica, sans-serif;
          font-size: 11.5px;
          line-height: 1;
          cursor: pointer;
          pointer-events: auto;
          opacity: 0.9;
          transition: background 140ms ease, transform 140ms ease;
          align-self: flex-end;
        }
        .reset-chip svg {
          width: 13px;
          height: 13px;
        }
        .reset-chip:hover {
          background: rgba(40, 40, 44, 0.92);
          transform: translateY(-1px);
        }
        .wrap.custom-pos .reset-chip {
          display: inline-flex;
        }
        .cue.active {
          opacity: 1;
        }
        .wrap.fast-mode .cue {
          transition: none;
        }
        .status-pill {
          display: none;
          align-items: center;
          padding: 3px 8px;
          border-radius: 3px;
          background: rgba(8, 8, 8, 0.75);
          color: rgba(255, 255, 255, 0.86);
          font-family: "YouTube Noto", "Roboto", Arial, Helvetica, sans-serif;
          font-size: clamp(12px, 1.35cqw, 15px);
          font-weight: 400;
          line-height: 1.3;
          text-align: center;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
        }
        .status-pill.active {
          display: inline-flex;
        }
      </style>
      <div class="wrap hidden">
        <button type="button" class="reset-chip" title="Вернуть субтитры вниз по центру" aria-label="Вернуть субтитры вниз по центру">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7"/>
            <path d="M3 4v5h5"/>
          </svg>
          <span>Вернуть вниз</span>
        </button>
        <div class="status-pill"><span class="status-text"></span></div>
        <div class="cue" title="Потяните субтитры, чтобы переместить"><div class="cue-line cue-en"></div><div class="cue-line cue-ru"></div></div>
      </div>
    `;

    this.hostEl = host;
    this.shadow = shadow;
    this.wrapEl = shadow.querySelector('.wrap');
    this.cueBoxEl = shadow.querySelector('.cue');
    this.cueEnEl = shadow.querySelector('.cue-en');
    this.cueRuEl = shadow.querySelector('.cue-ru');
    this.resetChipEl = shadow.querySelector('.reset-chip');
    this.statusPillEl = shadow.querySelector('.status-pill');

    playerEl.appendChild(host);

    this.cueBoxEl?.addEventListener('pointerdown', (e) => this.beginDrag(e));
    this.cueBoxEl?.addEventListener('pointermove', (e) => this.onDragMove(e));
    this.cueBoxEl?.addEventListener('pointerup', (e) => this.endDrag(e));
    this.cueBoxEl?.addEventListener('pointercancel', (e) => this.endDrag(e));
    this.resetChipEl?.addEventListener('click', () => {
      this.position = null;
      this.applyCustomPosition();
      this.onPositionChange?.(null);
    });

    this.syncPlayerClasses();
    this.classObserver = new MutationObserver(() => this.syncPlayerClasses());
    this.classObserver.observe(playerEl, {
      attributes: true,
      attributeFilter: ['class'],
    });

    this.applyVisibility();
    this.applyOpacity();
    this.applyFastMode();
  }

  unmount(): void {
    this.classObserver?.disconnect();
    this.classObserver = null;
    if (this.playerEl) {
      this.playerEl.classList.remove(NATIVE_HIDE_CLASS);
    }
    this.hostEl?.remove();
    this.hostEl = null;
    this.shadow = null;
    this.wrapEl = null;
    this.cueBoxEl = null;
    this.cueEnEl = null;
    this.cueRuEl = null;
    this.resetChipEl = null;
    this.statusPillEl = null;
    this.drag = null;
    this.playerEl = null;
    this.currentText = '';
    this.currentStatusText = '';
  }

  setNativeCaptionsHidden(hidden: boolean): void {
    if (!this.playerEl) return;
    ensureNativeHideStyleInjected();
    this.playerEl.classList.toggle(NATIVE_HIDE_CLASS, hidden);
  }

  setPipMode(active: boolean): void {
    if (this.pipMode === active) return;
    this.pipMode = active;
    this.applyVisibility();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.applyVisibility();
  }

  setBgOpacity(opacity: number): void {
    this.bgOpacity = Math.min(1, Math.max(0, opacity));
    this.applyOpacity();
  }

  setFastMode(fast: boolean): void {
    if (this.fastMode === fast) return;
    this.fastMode = fast;
    this.applyFastMode();
  }

  setSubtitle(
    payload: { en?: string; ru?: string } | null,
    mode: SubtitleLang,
  ): void {
    // Collapse ALL whitespace (ASR/HY-MT output often carries stray newlines)
    const en = payload?.en?.replace(/\s+/g, ' ').trim() ?? '';
    const ru = payload?.ru?.replace(/\s+/g, ' ').trim() ?? '';
    const key = `${mode}|${en}|${ru}`;
    if (this.currentText === key) return;
    this.currentText = key;
    if (!this.cueBoxEl || !this.cueEnEl || !this.cueRuEl) return;

    this.cueBoxEl.dataset.mode = mode;
    // A line is empty when its own text is missing; in parallel mode with no RU
    // the English line still shows (never worse than today's behaviour).
    const showRu = mode !== 'en' && ru.length > 0;
    const showEn = mode !== 'ru' && en.length > 0;
    this.cueRuEl.textContent = showRu ? ru : '';
    this.cueRuEl.classList.toggle('empty', !showRu);
    this.cueEnEl.textContent = showEn ? en : '';
    this.cueEnEl.classList.toggle('empty', !showEn);

    const visible = showRu || showEn;
    this.cueBoxEl.classList.toggle('active', visible);
  }

  /** Applies (or clears) a user-dragged subtitle position; null = default bottom-center */
  setSubtitlePosition(pos: SubtitlePosition | null): void {
    this.position = pos ? { ...pos } : null;
    this.applyCustomPosition();
  }

  private applyCustomPosition(): void {
    const wrap = this.wrapEl;
    if (!wrap) return;
    if (this.position) {
      wrap.classList.add('custom-pos');
      wrap.style.left = `${this.position.x * 100}%`;
      wrap.style.top = `${this.position.y * 100}%`;
    } else {
      wrap.classList.remove('custom-pos');
      wrap.style.left = '';
      wrap.style.top = '';
    }
  }

  private beginDrag(e: PointerEvent): void {
    if (e.button !== 0 || !this.playerEl || !this.cueBoxEl) return;
    const rect = this.playerEl.getBoundingClientRect();
    const cueRect = this.cueBoxEl.getBoundingClientRect();
    // Start from the current visual position so there is zero jump
    const baseX =
      this.position?.x ??
      ((cueRect.left + cueRect.width / 2 - rect.left) / Math.max(1, rect.width));
    const baseY =
      this.position?.y ??
      ((cueRect.top + cueRect.height / 2 - rect.top) / Math.max(1, rect.height));
    this.drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      baseX,
      baseY,
      moved: false,
    };
    try {
      this.cueBoxEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore capture failures
    }
    this.cueBoxEl.classList.add('dragging');
    e.preventDefault();
  }

  private onDragMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId || !this.playerEl) return;
    if (
      !d.moved &&
      Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) < 4
    ) {
      return;
    }
    d.moved = true;
    const rect = this.playerEl.getBoundingClientRect();
    const dx = (e.clientX - d.startX) / Math.max(1, rect.width);
    const dy = (e.clientY - d.startY) / Math.max(1, rect.height);
    this.position = {
      x: Math.min(0.94, Math.max(0.06, d.baseX + dx)),
      y: Math.min(0.95, Math.max(0.05, d.baseY + dy)),
    };
    this.applyCustomPosition();
  }

  private endDrag(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.pointerId !== e.pointerId || !this.cueBoxEl) return;
    this.drag = null;
    this.cueBoxEl.classList.remove('dragging');
    try {
      this.cueBoxEl.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (d.moved) {
      this.onPositionChange?.(this.position ? { ...this.position } : null);
    }
  }

  setStatusHint(text: string): void {
    if (this.currentStatusText === text) return;
    this.currentStatusText = text;
    if (!this.statusPillEl) return;

    const label = this.statusPillEl.querySelector('.status-text');
    if (label) label.textContent = text;
    this.statusPillEl.classList.toggle('active', Boolean(text));
  }

  private syncPlayerClasses(): void {
    if (!this.playerEl || !this.wrapEl) return;
    const cls = this.playerEl.classList;
    const controlsVisible = !cls.contains('ytp-autohide');
    this.wrapEl.classList.toggle('controls-visible', controlsVisible);

    const adNow = cls.contains('ad-showing') || cls.contains('ad-interrupting');
    if (adNow !== this.isAdPlaying) {
      this.isAdPlaying = adNow;
      this.applyVisibility();
    }
  }

  private applyVisibility(): void {
    if (!this.wrapEl) return;
    const shouldShow = this.visible && !this.isAdPlaying && !this.pipMode;
    this.wrapEl.classList.toggle('hidden', !shouldShow);
  }

  private applyOpacity(): void {
    if (!this.shadow) return;
    const host = this.shadow.host as HTMLElement;
    host.style.setProperty('--bg-opacity', String(this.bgOpacity));
  }

  private applyFastMode(): void {
    if (!this.wrapEl) return;
    this.wrapEl.classList.toggle('fast-mode', this.fastMode);
  }
}
