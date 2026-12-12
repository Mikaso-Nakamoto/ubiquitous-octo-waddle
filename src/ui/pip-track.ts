/**
 * Субтитры в окне «Картинка в картинке».
 *
 * Нативное PiP-окно — отдельное системное окно: DOM-оверлей туда не рисуется.
 * Единственный кроссбраузерный канал — текстовый трек: Firefox (WebVTT в PiP,
 * с v100) и Chrome рендерят cues на самом видео в PiP-окне, масштабируя их
 * под размер окна. Поэтому во время PiP мы ведём невидимый (в обычной
 * странице) track и переключаем его в 'showing' только в PiP, а DOM-оверлей
 * в PiP гасим.
 */
import type { SubtitleLang } from '../types/settings';

const CUE_STYLE_ID = 'yt-ru-subs-pip-cue-style';

function ensureCueStyle(): void {
  if (document.getElementById(CUE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = CUE_STYLE_ID;
  style.textContent = `
video::cue {
  background-color: rgba(8, 8, 8, 0.78);
  color: #ffffff;
  font-family: "YouTube Noto", Roboto, Arial, Helvetica, sans-serif;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
}
`;
  (document.head || document.documentElement).appendChild(style);
}

export interface PipSubtitlePayload {
  en?: string;
  ru?: string;
}

/** Текст cues для режима; null = подсказка не показывается. Чистая функция — покрыта тестами. */
export function buildPipCueText(
  payload: PipSubtitlePayload | null | undefined,
  mode: SubtitleLang,
): string | null {
  const en = payload?.en?.replace(/\s+/g, ' ').trim() ?? '';
  const ru = payload?.ru?.replace(/\s+/g, ' ').trim() ?? '';
  const showEn = mode !== 'ru' && en.length > 0;
  const showRu = mode !== 'en' && ru.length > 0;
  if (!showEn && !showRu) return null;
  const lines: string[] = [];
  if (showEn) lines.push(en);
  if (showRu) lines.push(ru);
  return lines.join('\n');
}

export class PipCueTrack {
  private video: HTMLVideoElement | null = null;
  private track: TextTrack | null = null;
  private active = false;
  private payload: PipSubtitlePayload | null = null;
  private mode: SubtitleLang = 'ru';
  /** Поднимается при входе/выходе из PiP — контент-скрипт по этому гасит DOM-оверлей */
  onPipChange: ((active: boolean) => void) | null = null;

  attach(video: HTMLVideoElement | null): void {
    if (this.video === video) return;
    this.detach();
    this.video = video;
    if (!video) return;
    ensureCueStyle();
    video.addEventListener('enterpictureinpicture', this.onEnter);
    video.addEventListener('leavepictureinpicture', this.onLeave);
    // PiP могли открыть до нашей привязки (поздний mount)
    if (document.pictureInPictureElement === video) this.beginPip();
  }

  detach(): void {
    if (this.video) {
      this.video.removeEventListener('enterpictureinpicture', this.onEnter);
      this.video.removeEventListener('leavepictureinpicture', this.onLeave);
    }
    this.clearCues();
    if (this.track) this.track.mode = 'hidden';
    this.video = null;
    this.track = null;
    this.active = false;
  }

  setSubtitle(payload: PipSubtitlePayload | null, mode: SubtitleLang): void {
    this.payload = payload;
    this.mode = mode;
    // Трек ведём только в PiP; в странице он остаётся 'hidden' и ничего не рисует
    if (this.active) this.refreshCue();
  }

  private onEnter = (): void => this.beginPip();
  private onLeave = (): void => this.endPip();

  private beginPip(): void {
    this.active = true;
    this.ensureTrack();
    if (this.track) this.track.mode = 'showing';
    this.refreshCue();
    this.onPipChange?.(true);
  }

  private endPip(): void {
    this.active = false;
    this.clearCues();
    if (this.track) this.track.mode = 'hidden';
    this.onPipChange?.(false);
  }

  private ensureTrack(): void {
    if (this.track || !this.video) return;
    try {
      this.track = this.video.addTextTrack('subtitles', 'Babel Fish', this.mode);
      this.track.mode = 'hidden';
    } catch {
      // addTextTrack может быть недоступен — PiP просто не получит наши субтитры
      this.track = null;
    }
  }

  private clearCues(): void {
    if (!this.track?.cues) return;
    for (const cue of Array.from(this.track.cues)) {
      this.track.removeCue(cue);
    }
  }

  private refreshCue(): void {
    if (!this.track || !this.video) return;
    this.clearCues();
    const text = buildPipCueText(this.payload, this.mode);
    if (!text) return;
    try {
      const end =
        Number.isFinite(this.video.duration) && this.video.duration > 0
          ? this.video.duration
          : 86_400;
      this.track.addCue(new VTTCue(0, end, text));
    } catch {
      // VTTCue недоступен — не ломаем воспроизведение
    }
  }
}
