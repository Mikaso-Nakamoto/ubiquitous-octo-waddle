/**
 * Color parsing & normalization.
 *
 * Accepts every common way of writing a color and normalizes to #rrggbb:
 *   #abc, #abcd, #aabbcc, #aabbccdd   (alpha is ignored — settings store opaque colors)
 *   aabbcc                            (hash optional)
 *   rgb(1, 2, 3) / rgb(1 2 3) / rgb(1 2 3 / 50%) / rgb(100%, 0%, 0%)
 *   hsl(120, 50%, 40%) / hsl(120 50% 40% / 25%)
 *   152, 251, 152           (bare RGB triplet, optional 4th alpha ignored)
 *   152 251 152             (space-separated, same as above)
 *   CSS named colors (148 keywords, e.g. "tomato", "rebeccapurple")
 *   any other valid CSS color (via the browser's own parser when available)
 */

const NAMED_COLORS: Record<string, string> = {
  'aliceblue': '#f0f8ff', 'antiquewhite': '#faebd7', 'aqua': '#00ffff', 'aquamarine': '#7fffd4', 'azure': '#f0ffff', 'beige': '#f5f5dc',
  'bisque': '#ffe4c4', 'black': '#000000', 'blanchedalmond': '#ffebcd', 'blue': '#0000ff', 'blueviolet': '#8a2be2', 'brown': '#a52a2a',
  'burlywood': '#deb887', 'cadetblue': '#5f9ea0', 'chartreuse': '#7fff00', 'chocolate': '#d2691e', 'coral': '#ff7f50', 'cornflowerblue': '#6495ed',
  'cornsilk': '#fff8dc', 'crimson': '#dc143c', 'cyan': '#00ffff', 'darkblue': '#00008b', 'darkcyan': '#008b8b', 'darkgoldenrod': '#b8860b',
  'darkgray': '#a9a9a9', 'darkgreen': '#006400', 'darkgrey': '#a9a9a9', 'darkkhaki': '#bdb76b', 'darkmagenta': '#8b008b', 'darkolivegreen': '#556b2f',
  'darkorange': '#ff8c00', 'darkorchid': '#9932cc', 'darkred': '#8b0000', 'darksalmon': '#e9967a', 'darkseagreen': '#8fbc8f', 'darkslateblue': '#483d8b',
  'darkslategray': '#2f4f4f', 'darkslategrey': '#2f4f4f', 'darkturquoise': '#00ced1', 'darkviolet': '#9400d3', 'deeppink': '#ff1493', 'deepskyblue': '#00bfff',
  'dimgray': '#696969', 'dimgrey': '#696969', 'dodgerblue': '#1e90ff', 'firebrick': '#b22222', 'floralwhite': '#fffaf0', 'forestgreen': '#228b22',
  'fuchsia': '#ff00ff', 'gainsboro': '#dcdcdc', 'ghostwhite': '#f8f8ff', 'gold': '#ffd700', 'goldenrod': '#daa520', 'gray': '#808080',
  'green': '#008000', 'greenyellow': '#adff2f', 'grey': '#808080', 'honeydew': '#f0fff0', 'hotpink': '#ff69b4', 'indianred': '#cd5c5c',
  'indigo': '#4b0082', 'ivory': '#fffff0', 'khaki': '#f0e68c', 'lavender': '#e6e6fa', 'lavenderblush': '#fff0f5', 'lawngreen': '#7cfc00',
  'lemonchiffon': '#fffacd', 'lightblue': '#add8e6', 'lightcoral': '#f08080', 'lightcyan': '#e0ffff', 'lightgoldenrodyellow': '#fafad2', 'lightgray': '#d3d3d3',
  'lightgreen': '#90ee90', 'lightgrey': '#d3d3d3', 'lightpink': '#ffb6c1', 'lightsalmon': '#ffa07a', 'lightseagreen': '#20b2aa', 'lightskyblue': '#87cefa',
  'lightslategray': '#778899', 'lightslategrey': '#778899', 'lightsteelblue': '#b0c4de', 'lightyellow': '#ffffe0', 'lime': '#00ff00', 'limegreen': '#32cd32',
  'linen': '#faf0e6', 'magenta': '#ff00ff', 'maroon': '#800000', 'mediumaquamarine': '#66cdaa', 'mediumblue': '#0000cd', 'mediumorchid': '#ba55d3',
  'mediumpurple': '#9370db', 'mediumseagreen': '#3cb371', 'mediumslateblue': '#7b68ee', 'mediumspringgreen': '#00fa9a', 'mediumturquoise': '#48d1cc', 'mediumvioletred': '#c71585',
  'midnightblue': '#191970', 'mintcream': '#f5fffa', 'mistyrose': '#ffe4e1', 'moccasin': '#ffe4b5', 'navajowhite': '#ffdead', 'navy': '#000080',
  'oldlace': '#fdf5e6', 'olive': '#808000', 'olivedrab': '#6b8e23', 'orange': '#ffa500', 'orangered': '#ff4500', 'orchid': '#da70d6',
  'palegoldenrod': '#eee8aa', 'palegreen': '#98fb98', 'paleturquoise': '#afeeee', 'palevioletred': '#db7093', 'papayawhip': '#ffefd5', 'peachpuff': '#ffdab9',
  'peru': '#cd853f', 'pink': '#ffc0cb', 'plum': '#dda0dd', 'powderblue': '#b0e0e6', 'purple': '#800080', 'rebeccapurple': '#663399',
  'red': '#ff0000', 'rosybrown': '#bc8f8f', 'royalblue': '#4169e1', 'saddlebrown': '#8b4513', 'salmon': '#fa8072', 'sandybrown': '#f4a460',
  'seagreen': '#2e8b57', 'seashell': '#fff5ee', 'sienna': '#a0522d', 'silver': '#c0c0c0', 'skyblue': '#87ceeb', 'slateblue': '#6a5acd',
  'slategray': '#708090', 'slategrey': '#708090', 'snow': '#fffafa', 'springgreen': '#00ff7f', 'steelblue': '#4682b4', 'tan': '#d2b48c',
  'teal': '#008080', 'thistle': '#d8bfd8', 'tomato': '#ff6347', 'turquoise': '#40e0d0', 'violet': '#ee82ee', 'wheat': '#f5deb3',
  'white': '#ffffff', 'whitesmoke': '#f5f5f5', 'yellow': '#ffff00', 'yellowgreen': '#9acd32',
};

function clamp255(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

function toHex2(n: number): string {
  return clamp255(n).toString(16).padStart(2, '0');
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}

type Rgb = { r: number; g: number; b: number };

function parseHexDigits(s: string): Rgb | null {
  if (!/^[0-9a-f]+$/.test(s)) return null;
  if (s.length === 3 || s.length === 4) {
    return {
      r: parseInt(s[0] + s[0], 16),
      g: parseInt(s[1] + s[1], 16),
      b: parseInt(s[2] + s[2], 16),
    };
  }
  if (s.length === 6 || s.length === 8) {
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
    };
  }
  return null;
}

function splitChannels(inner: string): { parts: string[]; alpha: string | null } {
  // Supports comma syntax (rgb(1, 2, 3, 0.5)) and space syntax (rgb(1 2 3 / 50%))
  let s = inner.trim();
  let alpha: string | null = null;
  const slash = s.lastIndexOf('/');
  if (slash >= 0) {
    alpha = s.slice(slash + 1).trim();
    s = s.slice(0, slash).trim();
  }
  if (s.includes(',')) {
    const parts = s.split(',').map((p) => p.trim());
    if (parts.length === 4) alpha = parts.pop() ?? null;
    return { parts, alpha };
  }
  return { parts: s.split(/\s+/).filter(Boolean), alpha };
}

function parseChannel(raw: string, isPercent: boolean): number | null {
  const t = raw.trim();
  if (t.endsWith('%')) {
    const p = Number(t.slice(0, -1));
    if (!Number.isFinite(p)) return null;
    return clamp255((p / 100) * 255);
  }
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return isPercent ? clamp255((n / 100) * 255) : clamp255(n);
}

function parseRgbFunction(s: string): Rgb | null {
  const m = s.match(/^rgba?\((.*)\)$/);
  if (!m) return null;
  const { parts } = splitChannels(m[1]);
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => parseChannel(p, p.endsWith('%')));
  if (nums.some((n) => n === null)) return null;
  return { r: nums[0] as number, g: nums[1] as number, b: nums[2] as number };
}

function hueToDegrees(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  const m = t.match(/^(-?\d+(?:\.\d+)?)(deg|rad|grad|turn)?$/);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  switch (m[2]) {
    case 'rad': n = (n * 180) / Math.PI; break;
    case 'grad': n = n * 0.9; break;
    case 'turn': n = n * 360; break;
    default: break;
  }
  return ((n % 360) + 360) % 360;
}

function parsePercentChannel(raw: string): number | null {
  const t = raw.trim();
  if (!t.endsWith('%')) return null;
  const n = Number(t.slice(0, -1));
  if (!Number.isFinite(n)) return null;
  return Math.min(1, Math.max(0, n / 100));
}

/** hsl(120, 50%, 40%) -> rgb */
function hslToRgb(hDeg: number, s: number, l: number): Rgb {
  const h = hDeg / 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
  const m = l - c / 2;
  let rp = 0, gp = 0, bp = 0;
  if (h < 1 / 6) [rp, gp, bp] = [c, x, 0];
  else if (h < 2 / 6) [rp, gp, bp] = [x, c, 0];
  else if (h < 3 / 6) [rp, gp, bp] = [0, c, x];
  else if (h < 4 / 6) [rp, gp, bp] = [0, x, c];
  else if (h < 5 / 6) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  return {
    r: clamp255((rp + m) * 255),
    g: clamp255((gp + m) * 255),
    b: clamp255((bp + m) * 255),
  };
}

/** Bare RGB triplet: "152, 251, 152" / "152 251 152" (optional 4th alpha, ignored) */
function parseBareRgb(s: string): Rgb | null {
  const { parts } = splitChannels(s);
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => parseChannel(p, p.endsWith('%')));
  if (nums.some((n) => n === null)) return null;
  return { r: nums[0] as number, g: nums[1] as number, b: nums[2] as number };
}

function parseHslFunction(s: string): Rgb | null {
  const m = s.match(/^hsla?\((.*)\)$/);
  if (!m) return null;
  const { parts } = splitChannels(m[1]);
  if (parts.length !== 3) return null;
  const h = hueToDegrees(parts[0]);
  const sCh = parsePercentChannel(parts[1]);
  const lCh = parsePercentChannel(parts[2]);
  if (h === null || sCh === null || lCh === null) return null;
  return hslToRgb(h, sCh, lCh);
}

/** Parse any supported color string to #rrggbb, or null when not a color */
export function parseCssColor(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  // hex (hash optional)
  const hexBody = s.startsWith('#') ? s.slice(1) : s;
  if (/^[0-9a-f]{3,8}$/.test(hexBody)) {
    const rgb = parseHexDigits(hexBody);
    if (rgb) return rgbToHex(rgb.r, rgb.g, rgb.b);
  }

  // rgb() / rgba()
  const rgbFn = parseRgbFunction(s);
  if (rgbFn) return rgbToHex(rgbFn.r, rgbFn.g, rgbFn.b);

  // hsl() / hsla()
  const hslFn = parseHslFunction(s);
  if (hslFn) return rgbToHex(hslFn.r, hslFn.g, hslFn.b);

  // CSS named colors
  const named = NAMED_COLORS[s];
  if (named) return named;

  // Bare RGB triplet (152, 251, 152)
  const bare = parseBareRgb(s);
  if (bare) return rgbToHex(bare.r, bare.g, bare.b);

  // Fallback: let the browser decide (color(srgb …), lab(), oklch(), system colors…)
  if (typeof document !== 'undefined') {
    const probe = document.createElement('span');
    probe.style.color = s;
    const resolved = probe.style.color;
    if (resolved) {
      const viaBrowser = parseRgbFunction(resolved.trim().toLowerCase());
      if (viaBrowser) return rgbToHex(viaBrowser.r, viaBrowser.g, viaBrowser.b);
    }
  }

  return null;
}

/** Validate & normalize a color to #rrggbb; falls back when invalid */
export function normalizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  return parseCssColor(raw) ?? fallback;
}

/** Convert a validated color to rgba() string with clamped alpha */
export function hexToRgba(hex: string, alpha: number): string {
  const n = normalizeHexColor(hex, '#000000');
  const r = parseInt(n.slice(1, 3), 16);
  const g = parseInt(n.slice(3, 5), 16);
  const b = parseInt(n.slice(5, 7), 16);
  const a = Math.min(1, Math.max(0, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
