/** Shared helpers for presenting OpenRouter models in the panel popover and the options page */

/** Two-letter monogram from a model id/name, e.g. 'meta-llama/llama-3.3-70b-instruct:free' → 'LL' */
export function modelMonogram(idOrName: string): string {
  const raw = (idOrName || 'ai').trim();
  const base = raw.replace(/^[^/]+\//, '').replace(/:free$/i, '') || 'ai';
  const tokens = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length === 0) return 'AI';
  if (tokens.length === 1) return tokens[0].slice(0, 2).toUpperCase();
  return (tokens[0][0] + tokens[1][0]).toUpperCase();
}

/** Deterministic hue (0..359) for a model id — stable badge color across sessions */
export function modelHue(id: string): number {
  let h = 0;
  for (const ch of id) {
    h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  }
  return h % 360;
}

export function modelBadgeStyle(id: string): string {
  return `background: hsl(${modelHue(id)} 58% 40%);`;
}

/** Short human label: prefers the catalog display name, strips the "(free)" noise */
export function shortModelName(id: string, cachedName?: string): string {
  const trimmedId = (id || '').trim();
  const name = (cachedName || '').trim();
  if (name) {
    return name.replace(/\s*\(free\)\s*/gi, ' ').replace(/\s+/g, ' ').trim();
  }
  return trimmedId.replace(/^[^/]+\//, '').replace(/:free$/i, '') || 'Модель не выбрана';
}

/** Compact context length: 131072 → '131k ctx' */
export function formatContextLength(len: number): string {
  if (!Number.isFinite(len) || len <= 0) return 'ctx —';
  if (len >= 1_000_000) return `${Number((len / 1_000_000).toFixed(1))}M ctx`;
  return `${Math.round(len / 1000)}k ctx`;
}
