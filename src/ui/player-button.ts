import type { PlayerStatusKind } from '../types/messages';

const BUTTON_ID = 'yt-ru-subs-player-btn';
const BUTTON_STYLE_ID = 'yt-ru-subs-player-btn-style';

function ensureButtonStyles(): void {
  if (document.getElementById(BUTTON_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = BUTTON_STYLE_ID;
  style.textContent = `
    #${BUTTON_ID} {
      position: relative;
      display: inline-flex !important;
      align-items: center;
      justify-content: center;
      width: 48px;
      height: 100%;
      padding: 0;
      border: none;
      background: transparent;
      cursor: pointer;
      vertical-align: top;
      opacity: 0.92;
      transition: opacity 120ms ease;
    }
    #${BUTTON_ID}:hover {
      opacity: 1;
    }
    #${BUTTON_ID} .yt-ru-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 20px;
      min-width: 26px;
      padding: 0 4px;
      border-radius: 3px;
      border: 1.6px solid rgba(255, 255, 255, 0.88);
      color: #ffffff;
      font-family: "YouTube Noto", "Roboto", system-ui, sans-serif;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.04em;
      line-height: 1;
      box-sizing: border-box;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    #${BUTTON_ID}[data-active="true"] .yt-ru-badge {
      background-color: #ffffff;
      color: #0f0f0f;
      border-color: #ffffff;
    }
    #${BUTTON_ID}::after {
      content: "";
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: 6px;
      height: 2.5px;
      border-radius: 2px;
      background: transparent;
      transition: background-color 140ms ease;
    }
    #${BUTTON_ID}[data-active="true"]::after {
      background: #f59e0b;
    }
    #${BUTTON_ID}[data-status="error"]::after {
      background: #ef4444;
    }
    #${BUTTON_ID}[data-status="no_english_captions"] .yt-ru-badge {
      opacity: 0.45;
    }
    #${BUTTON_ID}[data-status="translating"]::after,
    #${BUTTON_ID}[data-status="loading_track"]::after {
      background: #fbbf24;
      animation: ytRuPulseBar 1.1s ease-in-out infinite;
    }
    @keyframes ytRuPulseBar {
      0%, 100% { opacity: 0.35; }
      50% { opacity: 1; }
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

export class PlayerToggleButton {
  private btn: HTMLButtonElement | null = null;
  private onOpenMenu: () => void;
  private onQuickToggle: () => void;
  private active = false;
  private menuOpen = false;
  private status: PlayerStatusKind = 'idle';
  private tooltip = 'Babel Fish';

  constructor(onOpenMenu: () => void, onQuickToggle: () => void) {
    this.onOpenMenu = onOpenMenu;
    this.onQuickToggle = onQuickToggle;
  }

  mount(playerEl: HTMLElement): void {
    ensureButtonStyles();
    const controls = playerEl.querySelector('.ytp-right-controls');
    if (!controls) return;

    const existing = controls.querySelector<HTMLButtonElement>(`#${BUTTON_ID}`);
    if (existing) {
      this.btn = existing;
      this.syncState();
      return;
    }

    const btn = document.createElement('button');
    btn.id = BUTTON_ID;
    btn.type = 'button';
    btn.className = 'ytp-button';
    btn.setAttribute('aria-label', 'Babel Fish — настройки и субтитры');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.innerHTML = `<span class="yt-ru-badge">RU</span>`;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenMenu();
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onQuickToggle();
    });

    const ccButton = controls.querySelector('.ytp-subtitles-button');
    if (ccButton && ccButton.parentElement === controls) {
      controls.insertBefore(btn, ccButton.nextSibling);
    } else {
      controls.prepend(btn);
    }

    this.btn = btn;
    this.syncState();
  }

  setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.syncState();
  }

  update(active: boolean, status: PlayerStatusKind, tooltip: string): void {
    this.active = active;
    this.status = status;
    this.tooltip = tooltip;
    this.syncState();
  }

  unmount(): void {
    this.btn?.remove();
    this.btn = null;
  }

  private syncState(): void {
    if (!this.btn) return;
    this.btn.dataset.active = String(this.active);
    this.btn.dataset.status = this.status;
    this.btn.setAttribute('aria-pressed', String(this.active));
    this.btn.setAttribute('aria-expanded', String(this.menuOpen));
    this.btn.title = `${this.tooltip} · ЛКМ: меню, ПКМ / Alt+R: вкл/выкл`;
  }
}
