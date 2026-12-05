import { describe, expect, it } from 'vitest';
import {
  buildChunks,
  computeLookaheadWindowMs,
  getChunkSizeForProvider,
  planChunksToTranslate,
} from '../src/lib/chunk-planner';
import type { MergedCue } from '../src/types/captions';

function makeCues(count: number, stepMs = 5000): MergedCue[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    startMs: i * stepMs,
    endMs: (i + 1) * stepMs,
    text: `Sentence number ${i}.`,
  }));
}

describe('chunk-planner', () => {
  it('uses smaller chunks for local LM Studio than cloud providers', () => {
    expect(getChunkSizeForProvider('lmstudio')).toBe(8);
    expect(getChunkSizeForProvider('google')).toBe(12);
    expect(getChunkSizeForProvider('openai')).toBe(12);
  });

  it('translates only the current chunk when video is paused', () => {
    const chunks = buildChunks(makeCues(100, 5000), 10); // 10 chunks of 50s each
    const plan = planChunksToTranslate({
      chunks,
      currentTimeMs: 110_000, // inside chunk 2 (100s..150s)
      playbackRate: 2.0,
      isPaused: true,
      translatedChunkIndices: new Set(),
      inFlightChunkIndices: new Set(),
    });

    expect(plan).toEqual([2]);
  });

  it('scales lookahead window dynamically with playbackRate (1x -> 2x -> 3x)', () => {
    expect(computeLookaheadWindowMs(0.5)).toBe(95_000);
    expect(computeLookaheadWindowMs(1.0)).toBe(95_000);
    expect(computeLookaheadWindowMs(2.0)).toBe(190_000);
    expect(computeLookaheadWindowMs(3.0)).toBe(285_000);
    expect(computeLookaheadWindowMs(5.0)).toBe(360_000); // clamped at 360s

    const chunks = buildChunks(makeCues(120, 5000), 10); // 12 chunks of 50s each

    const plan1x = planChunksToTranslate({
      chunks,
      currentTimeMs: 10_000, // chunk 0
      playbackRate: 1.0,
      isPaused: false,
      translatedChunkIndices: new Set(),
      inFlightChunkIndices: new Set(),
    });

    const plan2x = planChunksToTranslate({
      chunks,
      currentTimeMs: 10_000, // chunk 0
      playbackRate: 2.0,
      isPaused: false,
      translatedChunkIndices: new Set(),
      inFlightChunkIndices: new Set(),
    });

    const plan3x = planChunksToTranslate({
      chunks,
      currentTimeMs: 10_000, // chunk 0
      playbackRate: 3.0,
      isPaused: false,
      translatedChunkIndices: new Set(),
      inFlightChunkIndices: new Set(),
    });

    expect(plan2x.length).toBeGreaterThan(plan1x.length);
    expect(plan3x.length).toBeGreaterThanOrEqual(plan2x.length);
    expect(plan1x[0]).toBe(0);
    expect(plan3x[0]).toBe(0);
  });

  it('skips already translated and in-flight chunks', () => {
    const chunks = buildChunks(makeCues(60, 5000), 10);
    const plan = planChunksToTranslate({
      chunks,
      currentTimeMs: 5_000,
      playbackRate: 1.0,
      isPaused: false,
      translatedChunkIndices: new Set([0]),
      inFlightChunkIndices: new Set([1]),
    });

    expect(plan).toEqual([2]);
  });
});
