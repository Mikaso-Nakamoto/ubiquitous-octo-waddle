export interface RawCaptionCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface MergedCue {
  id: number;
  startMs: number;
  endMs: number;
  text: string;
  translatedText?: string;
}

export interface SubtitleChunk {
  chunkIndex: number;
  startMs: number;
  endMs: number;
  cues: MergedCue[];
}

export interface CaptionTrackInfo {
  baseUrl: string;
  vssId: string;
  languageCode: string;
  kind?: string; // 'asr' for auto-generated
  isTranslatable: boolean;
  name: string;
}

export interface VideoCaptionMeta {
  videoId: string;
  videoTitle: string;
  englishTrack: CaptionTrackInfo | null;
  supportsYoutubeRuAutoTranslate: boolean;
}

/** YouTube timedtext fmt=json3 response structures */
export interface Json3Segment {
  utf8?: string;
  tOffsetMs?: number;
  acAsrConf?: number;
}

export interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  aAppend?: number;
  segs?: Json3Segment[];
}

export interface Json3Payload {
  events?: Json3Event[];
}
