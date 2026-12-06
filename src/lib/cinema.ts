/**
 * Helpers for the experimental "cinema" fullscreen layout:
 * video shrinks toward the left edge, docked panel occupies the right wall,
 * neon line waves frame the whole stage.
 */

export const CINEMA_PANEL_WIDTH = 400;
export const CINEMA_EDGE_GAP = 12;

/** Scale factor for the video element in cinema mode. */
export function computeCinemaScale(playerWidth: number, panelWidth = CINEMA_PANEL_WIDTH): number {
  if (!Number.isFinite(playerWidth) || playerWidth <= 0) return 0.78;
  const available = Math.max(320, playerWidth - panelWidth - CINEMA_EDGE_GAP);
  return Math.min(0.94, Math.max(0.52, available / playerWidth));
}

/** Deterministic pseudo-random in [0, 1) — stable per line index across frames. */
export function pseudoRandom01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
