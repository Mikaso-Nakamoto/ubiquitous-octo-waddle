import type { MergedCue, SubtitleChunk } from '../types/captions';
import type { ProviderId } from '../types/settings';

export function getChunkSizeForProvider(provider: ProviderId): number {
  switch (provider) {
    case 'lmstudio':
      // Compact 5-cue chunks maximize ID-alignment reliability on 7B local models & cut latency
      return 5;
    case 'openai':
    case 'gemini':
      return 12;
    case 'google':
    default:
      return 12;
  }
}

export function buildChunks(cues: MergedCue[], chunkSize: number): SubtitleChunk[] {
  if (cues.length === 0) return [];
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: SubtitleChunk[] = [];

  for (let i = 0; i < cues.length; i += size) {
    const slice = cues.slice(i, i + size);
    chunks.push({
      chunkIndex: chunks.length,
      startMs: slice[0].startMs,
      endMs: slice[slice.length - 1].endMs,
      cues: slice,
    });
  }

  return chunks;
}

/**
 * Finds the chunk index containing `timeMs`, or the next upcoming chunk if inside a gap.
 */
export function findChunkIndexForTime(chunks: SubtitleChunk[], timeMs: number): number {
  if (chunks.length === 0) return -1;

  for (let i = 0; i < chunks.length; i++) {
    if (timeMs <= chunks[i].endMs) {
      return i;
    }
  }
  return chunks.length - 1;
}

/**
 * Computes lookahead window in video-milliseconds scaled to playbackRate
 * so that 1.5x / 2x / 3x+ playback maintains ~90–120 real seconds of translated buffer.
 */
export function computeLookaheadWindowMs(playbackRate: number): number {
  const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  const effectiveRate = Math.max(1, safeRate);
  const targetVideoSec = Math.min(360, Math.max(90, Math.round(95 * effectiveRate)));
  return targetVideoSec * 1000;
}

export interface LookaheadPlanInput {
  chunks: SubtitleChunk[];
  currentTimeMs: number;
  playbackRate: number;
  isPaused: boolean;
  translatedChunkIndices: ReadonlySet<number>;
  inFlightChunkIndices: ReadonlySet<number>;
}

/**
 * Returns ordered chunk indices to translate right now:
 * 1. Always prioritizes the chunk covering `currentTimeMs` (even while paused, so the current screen is ready).
 * 2. When playing, adds upcoming chunks within the playbackRate-adaptive lookahead window.
 */
export function planChunksToTranslate(input: LookaheadPlanInput): number[] {
  const {
    chunks,
    currentTimeMs,
    playbackRate,
    isPaused,
    translatedChunkIndices,
    inFlightChunkIndices,
  } = input;

  if (chunks.length === 0) return [];

  const currentIdx = findChunkIndexForTime(chunks, currentTimeMs);
  if (currentIdx === -1) return [];

  const needed: number[] = [];

  const tryQueue = (idx: number) => {
    if (idx < 0 || idx >= chunks.length) return;
    if (translatedChunkIndices.has(idx) || inFlightChunkIndices.has(idx)) return;
    needed.push(idx);
  };

  // Priority 1: current chunk (always translate even if paused)
  tryQueue(currentIdx);

  if (isPaused) {
    return needed;
  }

  // Priority 2: lookahead chunks scaled to playbackRate
  const lookaheadMs = computeLookaheadWindowMs(playbackRate);
  const horizonMs = currentTimeMs + lookaheadMs;

  // Cap at 6 chunks ahead max to avoid over-fetching on sparse videos
  const maxAheadChunks = Math.min(6, Math.max(2, Math.ceil(Math.max(1, playbackRate) * 2)));

  for (let offset = 1; offset <= maxAheadChunks; offset++) {
    const idx = currentIdx + offset;
    if (idx >= chunks.length) break;
    const chunk = chunks[idx];
    // Always ensure at least the very next chunk (+1) is queued when playing
    if (offset > 1 && chunk.startMs > horizonMs) {
      break;
    }
    tryQueue(idx);
  }

  return needed;
}
