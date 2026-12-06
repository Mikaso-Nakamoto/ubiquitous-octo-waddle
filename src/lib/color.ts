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
