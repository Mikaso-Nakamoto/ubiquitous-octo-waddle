import { describe, expect, it } from 'vitest';
import { computeCinemaScale, pseudoRandom01, CINEMA_PANEL_WIDTH } from '../src/lib/cinema';

describe('computeCinemaScale', () => {
  it('shrinks the video so the right panel fits exactly', () => {
    // 1920px stage, 400px panel, 12px gap → video width = 1920 - 412 = 1508
    const s = computeCinemaScale(1920);
    expect(Math.round(1920 * s)).toBe(1920 - CINEMA_PANEL_WIDTH - 12);
  });

  it('clamps for tiny and huge stages', () => {
    expect(computeCinemaScale(100)).toBeGreaterThanOrEqual(0.52);
    expect(computeCinemaScale(4000)).toBeLessThanOrEqual(0.94);
    expect(computeCinemaScale(NaN)).toBe(0.78);
  });
});

describe('pseudoRandom01', () => {
  it('is deterministic and within [0, 1)', () => {
    for (let i = 0; i < 50; i++) {
      const a = pseudoRandom01(i * 3.7 + 1);
      expect(a).toBe(pseudoRandom01(i * 3.7 + 1));
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThan(1);
    }
  });
});
