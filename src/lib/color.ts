/** Validate & normalize a hex color to lowercase #rrggbb; falls back when invalid */
export function normalizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  let s = raw.trim().toLowerCase();
  if (s.startsWith('#')) s = s.slice(1);
  if (/^[0-9a-f]{3}$/.test(s)) {
    s = s.split('').map((c) => c + c).join('');
  }
  if (!/^[0-9a-f]{6}$/.test(s)) return fallback;
  return `#${s}`;
}

/** Convert a validated hex color to rgba() string with clamped alpha */
export function hexToRgba(hex: string, alpha: number): string {
  const n = normalizeHexColor(hex, '#000000');
  const r = parseInt(n.slice(1, 3), 16);
  const g = parseInt(n.slice(3, 5), 16);
  const b = parseInt(n.slice(5, 7), 16);
  const a = Math.min(1, Math.max(0, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
