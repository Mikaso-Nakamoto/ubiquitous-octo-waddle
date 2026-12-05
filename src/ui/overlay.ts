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
  private fastMode = false;
  private currentText = '';
  private currentStatusText = '';
  private isAdPlaying = false;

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
          max-width: min(88%, 980px);
          padding: 0.28em 0.62em;
          border-radius: 8px;
          background-color: rgba(10, 10, 14, var(--bg-opacity));
          color: #ffffff;
          font-family: "Inter", "Roboto", "YouTube Noto", system-ui, -apple-system, sans-serif;
          font-size: clamp(16px, 2.55cqw, 36px);
          font-weight: 500;
          line-height: 1.35;
          letter-spacing: 0.005em;
          text-align: center;
          text-wrap: balance;
          white-space: pre-wrap;
          word-break: break-word;
          text-shadow:
            0 1px 3px rgba(0, 0, 0, 0.92),
            0 0 8px rgba(0, 0, 0, 0.65);
          opacity: 0;
          transform: translateY(2px);
          transition: opacity 90ms ease-out, transform 90ms ease-out;
          box-sizing: border-box;
        }
        .cue.active {
          opacity: 1;
          transform: translateY(0);
        }
        .wrap.fast-mode .cue {
          transition: none;
          transform: none;
        }
        .status-pill {
          display: none;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border-radius: 999px;
          background: rgba(16, 16, 22, 0.78);
          border: 1px solid rgba(255, 255, 255, 0.14);
          color: rgba(244, 244, 248, 0.92);
          font-family: "Inter", "Roboto", system-ui, sans-serif;
          font-size: clamp(11px, 1.25cqw, 14px);
          font-weight: 500;
          letter-spacing: 0.01em;
          backdrop-filter: blur(6px);
        }
        .status-pill.active {
          display: inline-flex;
        }
        .status-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #ef4444;
          animation: pulse 1.2s ease-in-out infinite;
        }
        @keyframes pulse {
          0%, 100% { opacity: 0.45; transform: scale(0.9); }
          50% { opacity: 1; transform: scale(1.15); }
        }
      </style>
      <div class="wrap hidden">
        <div class="status-pill"><span class="status-dot"></span><span class="status-text"></span></div>
        <div class="cue"></div>
      </div>
    `;

    this.hostEl = host;
    this.shadow = shadow;
    this.wrapEl = shadow.querySelector('.wrap');
    this.cueBoxEl = shadow.querySelector('.cue');
    this.statusPillEl = shadow.querySelector('.status-pill');

    playerEl.appendChild(host);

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
    this.statusPillEl = null;
    this.playerEl = null;
    this.currentText = '';
    this.currentStatusText = '';
  }

  setNativeCaptionsHidden(hidden: boolean): void {
    if (!this.playerEl) return;
    ensureNativeHideStyleInjected();
    this.playerEl.classList.toggle(NATIVE_HIDE_CLASS, hidden);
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

  setSubtitleText(text: string): void {
    if (this.currentText === text) return;
    this.currentText = text;
    if (!this.cueBoxEl) return;

    if (!text) {
      this.cueBoxEl.classList.remove('active');
      this.cueBoxEl.textContent = '';
    } else {
      this.cueBoxEl.textContent = text;
      this.cueBoxEl.classList.add('active');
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
    const shouldShow = this.visible && !this.isAdPlaying;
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
