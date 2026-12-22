/**
 * Smart email color adaptation engine for Dark / Light mode.
 *
 * Transforms light-optimized HTML emails (inline styles, legacy `bgcolor` /
 * `<font color>` attributes, and embedded `<style>` blocks) into a cohesive
 * dark palette while preserving brand banners, saturated accents, contrast
 * ratios, and all images/logos — without using CSS `filter: invert()` so
 * WebKitGTK software-composited scrolling stays fast on Wayland.
 */

export interface RgbaColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

/** Base dark surface for adapted emails (matches Zoho-style dark charcoal card). */
export const DARK_EMAIL_BG_HEX = "#1a1a1d";
export const DARK_EMAIL_BG_RGB: RgbaColor = { r: 26, g: 26, b: 29, a: 1 };
export const DARK_EMAIL_FG_HEX = "#e4e4e7";
export const DARK_EMAIL_MUTED_HEX = "#a1a1aa";
export const DARK_EMAIL_BORDER_HEX = "#2e2e33";
export const DARK_EMAIL_LINK_HEX = "#4da6ff";

export const LIGHT_EMAIL_BG_HEX = "#ffffff";
export const LIGHT_EMAIL_FG_HEX = "#18181b";
export const LIGHT_EMAIL_MUTED_HEX = "#52525b";
export const LIGHT_EMAIL_BORDER_HEX = "#e4e4e7";
export const LIGHT_EMAIL_LINK_HEX = "#0070f3";

/** Standard CSS named colors (lowercase -> 6-digit hex without '#'). */
const NAMED_COLORS: Record<string, string> = {
  aliceblue: "f0f8ff",
  antiquewhite: "faebd7",
  aqua: "00ffff",
  aquamarine: "7fffd4",
  azure: "f0ffff",
  beige: "f5f5dc",
  bisque: "ffe4c4",
  black: "000000",
  blanchedalmond: "ffebcd",
  blue: "0000ff",
  blueviolet: "8a2be2",
  brown: "a52a2a",
  burlywood: "deb887",
  cadetblue: "5f9ea0",
  chartreuse: "7fff00",
  chocolate: "d2691e",
  coral: "ff7f50",
  cornflowerblue: "6495ed",
  cornsilk: "fff8dc",
  crimson: "dc143c",
  cyan: "00ffff",
  darkblue: "00008b",
  darkcyan: "008b8b",
  darkgoldenrod: "b8860b",
  darkgray: "a9a9a9",
  darkgreen: "006400",
  darkgrey: "a9a9a9",
  darkkhaki: "bdb76b",
  darkmagenta: "8b008b",
  darkolivegreen: "556b2f",
  darkorange: "ff8c00",
  darkorchid: "9932cc",
  darkred: "8b0000",
  darksalmon: "e9967a",
  darkseagreen: "8fbc8f",
  darkslateblue: "483d8b",
  darkslategray: "2f4f4f",
  darkslategrey: "2f4f4f",
  darkturquoise: "00ced1",
  darkviolet: "9400d3",
  deeppink: "ff1493",
  deepskyblue: "00bfff",
  dimgray: "696969",
  dimgrey: "696969",
  dodgerblue: "1e90ff",
  firebrick: "b22222",
  floralwhite: "fffaf0",
  forestgreen: "228b22",
  fuchsia: "ff00ff",
  gainsboro: "dcdcdc",
  ghostwhite: "f8f8ff",
  gold: "ffd700",
  goldenrod: "daa520",
  gray: "808080",
  green: "008000",
  greenyellow: "adff2f",
  grey: "808080",
  honeydew: "f0fff0",
  hotpink: "ff69b4",
  indianred: "cd5c5c",
  indigo: "4b0082",
  ivory: "fffff0",
  khaki: "f0e68c",
  lavender: "e6e6fa",
  lavenderblush: "fff0f5",
  lawngreen: "7cfc00",
  lemonchiffon: "fffacd",
  lightblue: "add8e6",
  lightcoral: "f08080",
  lightcyan: "e0ffff",
  lightgoldenrodyellow: "fafad2",
  lightgray: "d3d3d3",
  lightgreen: "90ee90",
  lightgrey: "d3d3d3",
  lightpink: "ffb6c1",
  lightsalmon: "ffa07a",
  lightseagreen: "20b2aa",
  lightskyblue: "87cefa",
  lightslategray: "778899",
  lightslategrey: "778899",
  lightsteelblue: "b0c4de",
  lightyellow: "ffffe0",
  lime: "00ff00",
  limegreen: "32cd32",
  linen: "faf0e6",
  magenta: "ff00ff",
  maroon: "800000",
  mediumaquamarine: "66cdaa",
  mediumblue: "0000cd",
  mediumorchid: "ba55d3",
  mediumpurple: "9370db",
  mediumseagreen: "3cb371",
  mediumslateblue: "7b68ee",
  mediumspringgreen: "00fa9a",
  mediumturquoise: "48d1cc",
  mediumvioletred: "c71585",
  midnightblue: "191970",
  mintcream: "f5fffa",
  mistyrose: "ffe4e1",
  moccasin: "ffe4b5",
  navajowhite: "ffdead",
  navy: "000080",
  oldlace: "fdf5e6",
  olive: "808000",
  olivedrab: "6b8e23",
  orange: "ffa500",
  orangered: "ff4500",
  orchid: "da70d6",
  palegoldenrod: "eee8aa",
  palegreen: "98fb98",
  paleturquoise: "afeeee",
  palevioletred: "db7093",
  papayawhip: "ffefd5",
  peachpuff: "ffdab9",
  peru: "cd853f",
  pink: "ffc0cb",
  plum: "dda0dd",
  powderblue: "b0e0e6",
  purple: "800080",
  rebeccapurple: "663399",
  red: "ff0000",
  rosybrown: "bc8f8f",
  royalblue: "4169e1",
  saddlebrown: "8b4513",
  salmon: "fa8072",
  sandybrown: "f4a460",
  seagreen: "2e8b57",
  seashell: "fff5ee",
  sienna: "a0522d",
  silver: "c0c0c0",
  skyblue: "87ceeb",
  slateblue: "6a5acd",
  slategray: "708090",
  slategrey: "708090",
  snow: "fffafa",
  springgreen: "00ff7f",
  steelblue: "4682b4",
  tan: "d2b48c",
  teal: "008080",
  thistle: "d8bfd8",
  tomato: "ff6347",
  turquoise: "40e0d0",
  violet: "ee82ee",
  wheat: "f5deb3",
  white: "ffffff",
  whitesmoke: "f5f5f5",
  yellow: "ffff00",
  yellowgreen: "9acd32",
};

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function parseColor(input: string): RgbaColor | null {
  const raw = input.trim().toLowerCase();
  if (
    !raw ||
    raw === "transparent" ||
    raw === "inherit" ||
    raw === "initial" ||
    raw === "unset" ||
    raw === "currentcolor" ||
    raw === "none" ||
    raw === "auto"
  ) {
    return null;
  }

  // Named color
  const named = NAMED_COLORS[raw];
  if (named) {
    return {
      r: parseInt(named.slice(0, 2), 16),
      g: parseInt(named.slice(2, 4), 16),
      b: parseInt(named.slice(4, 6), 16),
      a: 1,
    };
  }

  // Hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or bare 6-char hex (legacy bgcolor="ffffff")
  const hexMatch = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(raw);
  if (hexMatch && (raw.startsWith("#") || hexMatch[1].length === 6)) {
    const h = hexMatch[1];
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  // rgb() / rgba() (comma or space-separated)
  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/.exec(raw);
  if (rgbMatch) {
    const parts = rgbMatch[1]
      .replace(/\s*\/\s*/, ",")
      .split(/[\s,]+/)
      .filter(Boolean);
    if (parts.length >= 3) {
      const parseChannel = (p: string): number | null => {
        if (p.endsWith("%")) {
          const n = parseFloat(p);
          return Number.isFinite(n) ? clamp(Math.round((n / 100) * 255), 0, 255) : null;
        }
        const n = parseFloat(p);
        return Number.isFinite(n) ? clamp(Math.round(n), 0, 255) : null;
      };
      const r = parseChannel(parts[0]);
      const g = parseChannel(parts[1]);
      const b = parseChannel(parts[2]);
      if (r === null || g === null || b === null) return null;
      let a = 1;
      if (parts[3] !== undefined) {
        const rawA = parts[3].endsWith("%")
          ? parseFloat(parts[3]) / 100
          : parseFloat(parts[3]);
        if (Number.isFinite(rawA)) a = clamp(rawA, 0, 1);
      }
      return { r, g, b, a };
    }
  }

  // hsl() / hsla()
  const hslMatch = /^hsla?\(\s*([^)]+)\s*\)$/.exec(raw);
  if (hslMatch) {
    const parts = hslMatch[1]
      .replace(/\s*\/\s*/, ",")
      .split(/[\s,]+/)
      .filter(Boolean);
    if (parts.length >= 3) {
      const h = parseFloat(parts[0]);
      const s = parseFloat(parts[1]) / 100;
      const l = parseFloat(parts[2]) / 100;
      if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) {
        return null;
      }
      let a = 1;
      if (parts[3] !== undefined) {
        const rawA = parts[3].endsWith("%")
          ? parseFloat(parts[3]) / 100
          : parseFloat(parts[3]);
        if (Number.isFinite(rawA)) a = clamp(rawA, 0, 1);
      }
      const rgb = hslToRgb(((h % 360) + 360) % 360, clamp(s, 0, 1), clamp(l, 0, 1));
      return { ...rgb, a };
    }
  }

  return null;
}

export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;

  if (max === min) {
    return { h: 0, s: 0, l };
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  switch (max) {
    case rn:
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      break;
    case gn:
      h = ((bn - rn) / d + 2) * 60;
      break;
    case bn:
      h = ((rn - gn) / d + 4) * 60;
      break;
  }

  return { h, s, l };
}

export function hslToRgb(
  h: number,
  s: number,
  l: number,
): { r: number; g: number; b: number } {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (hn < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (hn < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (hn < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (hn < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }

  return {
    r: clamp(Math.round((r1 + m) * 255), 0, 255),
    g: clamp(Math.round((g1 + m) * 255), 0, 255),
    b: clamp(Math.round((b1 + m) * 255), 0, 255),
  };
}

export function relativeLuminance(c: { r: number; g: number; b: number }): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

export function contrastRatio(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number },
): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export function blendOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  if (fg.a >= 0.999) return { ...fg, a: 1 };
  const a = fg.a;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1,
  };
}

export function formatColor(c: RgbaColor): string {
  if (c.a >= 0.999) {
    const hex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
    return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
  }
  const alpha = Math.round(clamp(c.a, 0, 1) * 1000) / 1000;
  return `rgba(${clamp(Math.round(c.r), 0, 255)}, ${clamp(Math.round(c.g), 0, 255)}, ${clamp(Math.round(c.b), 0, 255)}, ${alpha})`;
}

/**
 * Adapts a background color for dark mode:
 * - White / near-white (#ffffff) -> dark charcoal (#1c1c1e)
 * - Light tinted backgrounds (#f0f8fc) -> dark tinted slate (#1b272d)
 * - Light grey outer backdrops (#dcdcdc) -> elevated dark grey (#3a3a3d), preserving card depth
 * - Already-dark or rich saturated brand backgrounds (#006ba6, #0070f3, #111827) -> preserved!
 */
export function adaptBackgroundColor(color: RgbaColor): {
  color: RgbaColor;
  transformed: boolean;
} {
  if (color.a < 0.05) {
    return { color, transformed: false };
  }

  const { h, s, l } = rgbToHsl(color.r, color.g, color.b);

  // Light and very-light surfaces (l >= 0.80): invert lightness into dark charcoal range
  if (l >= 0.8) {
    const newL = 0.11 + (1 - l) * 0.85; // 1.0 -> 0.11 (#1c1c1c), 0.86 -> 0.23 (#3b3b3b), 0.80 -> 0.28
    const newS = s <= 0.08 ? s : Math.min(s * 0.42, 0.28);
    const rgb = hslToRgb(h, newS, newL);
    return { color: { ...rgb, a: color.a }, transformed: true };
  }

  // Medium-light pastel / grey surfaces (0.52 <= l < 0.80)
  if (l >= 0.52) {
    // Keep very saturated mid-bright accents (e.g. vivid orange/green badges around l=0.52..0.58)
    if (l < 0.6 && s > 0.65) {
      return { color, transformed: false };
    }
    const newL = 0.28 + (0.8 - l) * 0.22; // 0.80 -> 0.28, 0.52 -> 0.34
    const newS = s <= 0.12 ? s : Math.min(s * 0.62, 0.45);
    const rgb = hslToRgb(h, newS, newL);
    return { color: { ...rgb, a: color.a }, transformed: true };
  }

  // Already-dark or rich saturated brand backgrounds (l < 0.52): preserve!
  // Slightly lift pure black so it still separates from OLED #000000 app chrome.
  if (l < 0.04 && s < 0.1) {
    return { color: { r: 16, g: 16, b: 18, a: color.a }, transformed: false };
  }

  return { color, transformed: false };
}

/**
 * Adapts a text/foreground color so it maintains >= 4.5:1 WCAG AA contrast
 * against its effective background color in dark mode.
 */
export function adaptTextColor(
  color: RgbaColor,
  effectiveBg: RgbaColor = DARK_EMAIL_BG_RGB,
): RgbaColor {
  if (color.a < 0.05) return color;

  const composited = blendOver(color, effectiveBg);
  if (contrastRatio(composited, effectiveBg) >= 4.5) {
    return color;
  }

  const bgIsDark = relativeLuminance(effectiveBg) < 0.35;
  const { h, s, l } = rgbToHsl(color.r, color.g, color.b);

  if (bgIsDark) {
    // Neutral / near-neutral dark text -> crisp light grey / off-white
    if (s < 0.14) {
      let targetL = clamp(0.92 - l * 0.48, 0.68, 0.93);
      let rgb = hslToRgb(h, s * 0.5, targetL);
      while (contrastRatio(rgb, effectiveBg) < 4.8 && targetL < 0.96) {
        targetL = Math.min(0.96, targetL + 0.04);
        rgb = hslToRgb(h, s * 0.5, targetL);
      }
      return { ...rgb, a: color.a };
    }

    // Chromatic text (links, headings, accents) -> preserve hue, boost lightness for contrast
    const targetS = clamp(Math.max(s, 0.48), 0.48, 0.92);
    let targetL = Math.max(l, 0.56);
    let rgb = hslToRgb(h, targetS, targetL);
    while (contrastRatio(rgb, effectiveBg) < 4.8 && targetL < 0.88) {
      targetL = Math.min(0.88, targetL + 0.04);
      rgb = hslToRgb(h, targetS, targetL);
    }
    return { ...rgb, a: color.a };
  }

  // Rare case: light brand surface was preserved — ensure text is dark enough
  let targetL = Math.min(l, 0.32);
  let rgb = hslToRgb(h, s, targetL);
  while (contrastRatio(rgb, effectiveBg) < 4.8 && targetL > 0.05) {
    targetL = Math.max(0.05, targetL - 0.04);
    rgb = hslToRgb(h, s, targetL);
  }
  return { ...rgb, a: color.a };
}

/**
 * Adapts a border/divider color for dark mode.
 */
export function adaptBorderColor(color: RgbaColor): RgbaColor {
  if (color.a < 0.05) return color;
  const { h, s, l } = rgbToHsl(color.r, color.g, color.b);

  // Light borders (#e5e5e5, #cccccc, #ffffff) -> subtle dark borders
  if (l > 0.65) {
    const newL = 0.2 + (1 - l) * 0.35;
    const newS = s <= 0.1 ? s : Math.min(s * 0.5, 0.3);
    const rgb = hslToRgb(h, newS, newL);
    return { ...rgb, a: color.a };
  }

  // Ultra-dark borders (#000000, #222222) -> lift slightly so dividers remain visible
  if (l < 0.18 && s < 0.2) {
    const rgb = hslToRgb(h, s, 0.28);
    return { ...rgb, a: color.a };
  }

  return color;
}

/** Matches hex, rgb/rgba, hsl/hsla, or standalone color words in CSS values. */
const COLOR_TOKEN_RE =
  /(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|\b[a-zA-Z]{3,20}\b)/g;

function splitCssDeclarations(declarations: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let parenDepth = 0;

  for (let i = 0; i < declarations.length; i++) {
    const ch = declarations[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
    } else if (ch === "(" && !inSingle && !inDouble) {
      parenDepth += 1;
      current += ch;
    } else if (ch === ")" && !inSingle && !inDouble && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
    } else if (ch === ";" && !inSingle && !inDouble && parenDepth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function replaceColorsInValue(
  value: string,
  mapper: (c: RgbaColor) => RgbaColor,
): string {
  return value.replace(COLOR_TOKEN_RE, (token, _group, offset: number, src: string) => {
    // Do not corrupt CSS custom property names such as `var(--white)`
    if (offset >= 2 && src.slice(offset - 2, offset) === "--") {
      return token;
    }
    // Avoid parsing CSS keywords like "solid", "dashed", "none", "repeat", "linear", "top", "left"
    const parsed = parseColor(token);
    if (!parsed) return token;
    return formatColor(mapper(parsed));
  });
}

function extractFirstColor(value: string): RgbaColor | null {
  const matches = value.match(COLOR_TOKEN_RE);
  if (!matches) return null;
  for (const token of matches) {
    const parsed = parseColor(token);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Transforms CSS declarations inside a rule body (e.g. `color: #333; background: #fff;`).
 */
function transformCssDeclarations(
  declarations: string,
  effectiveBg: RgbaColor,
): { css: string; nextBg: RgbaColor } {
  const parts = splitCssDeclarations(declarations);
  const parsedDecls: Array<{
    raw: string;
    prop: string;
    val: string;
    suffix: string;
  }> = [];

  for (const rawDecl of parts) {
    const decl = rawDecl.trim();
    if (!decl) continue;
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) {
      parsedDecls.push({ raw: decl, prop: "", val: "", suffix: "" });
      continue;
    }
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = decl.slice(colonIdx + 1).trim();
    const important = /!important\s*$/i.test(rawVal);
    const val = rawVal.replace(/!important\s*$/i, "").trim();
    const suffix = important ? " !important" : "";
    parsedDecls.push({ raw: decl, prop, val, suffix });
  }

  // Pass 1: Resolve effective background first so declaration order (e.g. color before background) doesn't matter
  let nextBg = effectiveBg;
  for (const d of parsedDecls) {
    if (d.prop === "background-color") {
      const parsed = parseColor(d.val);
      if (parsed) {
        nextBg = blendOver(adaptBackgroundColor(parsed).color, effectiveBg);
      }
    } else if (d.prop === "background" || d.prop === "background-image") {
      const masked = d.val.replace(/url\([^)]*\)/gi, "");
      const firstColor = extractFirstColor(masked);
      if (firstColor) {
        nextBg = blendOver(adaptBackgroundColor(firstColor).color, effectiveBg);
      }
    }
  }

  // Pass 2: Transform all declarations using the resolved `nextBg`
  const out: string[] = [];
  for (const d of parsedDecls) {
    if (!d.prop) {
      out.push(d.raw);
      continue;
    }

    if (d.prop === "background-color") {
      const parsed = parseColor(d.val);
      if (parsed) {
        const adapted = adaptBackgroundColor(parsed);
        out.push(`${d.prop}: ${formatColor(adapted.color)}${d.suffix}`);
        continue;
      }
    } else if (d.prop === "background" || d.prop === "background-image") {
      const urlPlaceholders: string[] = [];
      const masked = d.val.replace(/url\([^)]*\)/gi, (m) => {
        urlPlaceholders.push(m);
        return `__URL_${urlPlaceholders.length - 1}__`;
      });

      const transformed = replaceColorsInValue(
        masked,
        (c) => adaptBackgroundColor(c).color,
      );
      const restored = transformed.replace(
        /__URL_(\d+)__/g,
        (_, i) => urlPlaceholders[Number(i)],
      );

      out.push(`${d.prop}: ${restored}${d.suffix}`);
      continue;
    } else if (d.prop === "color") {
      const parsed = parseColor(d.val);
      if (parsed) {
        const adapted = adaptTextColor(parsed, nextBg);
        out.push(`${d.prop}: ${formatColor(adapted)}${d.suffix}`);
        continue;
      }
    } else if (
      d.prop === "border" ||
      d.prop === "border-top" ||
      d.prop === "border-right" ||
      d.prop === "border-bottom" ||
      d.prop === "border-left" ||
      d.prop === "border-color" ||
      d.prop === "border-top-color" ||
      d.prop === "border-right-color" ||
      d.prop === "border-bottom-color" ||
      d.prop === "border-left-color" ||
      d.prop === "outline" ||
      d.prop === "outline-color"
    ) {
      const transformed = replaceColorsInValue(d.val, adaptBorderColor);
      out.push(`${d.prop}: ${transformed}${d.suffix}`);
      continue;
    } else if (d.prop === "box-shadow") {
      // Drop heavy shadows for crisp dark rendering and WebKitGTK scroll performance
      continue;
    } else if (d.prop === "fill" || d.prop === "stroke") {
      const parsed = parseColor(d.val);
      if (parsed) {
        const adapted = adaptTextColor(parsed, nextBg);
        out.push(`${d.prop}: ${formatColor(adapted)}${d.suffix}`);
        continue;
      }
    }

    out.push(d.raw);
  }

  return { css: out.join("; "), nextBg };
}

/**
 * Unwraps or strips `@media (prefers-color-scheme: dark)` blocks from a stylesheet.
 */
function processColorSchemeMediaQueries(
  css: string,
  mode: "dark" | "light",
): string {
  const re = /@media[^{]*prefers-color-scheme\s*:\s*(dark|light)[^{]*\{/gi;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(css)) !== null) {
    const start = match.index;
    const scheme = match[1].toLowerCase();
    const bodyStart = start + match[0].length;

    // Find matching closing brace
    let depth = 1;
    let i = bodyStart;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    const bodyEnd = i - 1;
    const inner = css.slice(bodyStart, bodyEnd);

    result += css.slice(cursor, start);
    if (scheme === mode) {
      // Unwrap matching scheme rules so they apply regardless of OS theme
      result += inner;
    }
    // Otherwise drop the opposite scheme's media block
    cursor = i;
    re.lastIndex = i;
  }

  result += css.slice(cursor);
  return result;
}

/**
 * Scopes `html` / `body` selectors to `.email-root` and optionally adapts colors
 * in an embedded `<style>` stylesheet.
 */
function transformStylesheet(css: string, renderDark: boolean): string {
  let processed = processColorSchemeMediaQueries(
    css,
    renderDark ? "dark" : "light",
  );

  // Scope top-level html / body selectors to .email-root inside Shadow DOM
  processed = processed.replace(
    /(^|[,}\s])(html|body)(?=[\s,{:.#>+~[])/gi,
    "$1.email-root",
  );

  if (!renderDark) {
    return processed;
  }

  // Transform declaration blocks `{ ... }` that don't contain nested `{` (i.e. leaf rules)
  return processed.replace(/\{([^{}]+)\}/g, (_full, body: string) => {
    const { css: adapted } = transformCssDeclarations(body, DARK_EMAIL_BG_RGB);
    return `{ ${adapted} }`;
  });
}

/**
 * Walks the email DOM tree recursively, tracking each element's effective
 * background color and adapting inline styles + legacy HTML color attributes.
 */
function adaptElementTree(el: Element, inheritedBg: RgbaColor): void {
  let currentBg = inheritedBg;

  // 1. Legacy `bgcolor` attribute (very common in HTML email tables)
  const bgcolorAttr = el.getAttribute("bgcolor");
  if (bgcolorAttr) {
    const parsed = parseColor(bgcolorAttr);
    if (parsed) {
      const adapted = adaptBackgroundColor(parsed);
      currentBg = blendOver(adapted.color, inheritedBg);
      el.setAttribute("bgcolor", formatColor(adapted.color));
    }
  }

  // 2. Inline `style="..."` attribute
  const styleAttr = el.getAttribute("style");
  if (styleAttr) {
    const { css, nextBg } = transformCssDeclarations(styleAttr, currentBg);
    currentBg = nextBg;
    if (css) {
      el.setAttribute("style", css);
    } else {
      el.removeAttribute("style");
    }
  }

  // 3. Legacy `<font color="...">` attribute
  if (el.tagName === "FONT") {
    const colorAttr = el.getAttribute("color");
    if (colorAttr) {
      const parsed = parseColor(colorAttr);
      if (parsed) {
        el.setAttribute("color", formatColor(adaptTextColor(parsed, currentBg)));
      }
    }
  }

  // 4. Legacy `<hr color="...">` or `<table bordercolor="...">`
  const borderColorAttr = el.getAttribute("bordercolor");
  if (borderColorAttr) {
    const parsed = parseColor(borderColorAttr);
    if (parsed) {
      el.setAttribute("bordercolor", formatColor(adaptBorderColor(parsed)));
    }
  }

  // 5. Inline SVG fill/stroke attributes (do not touch <img>)
  if (el.namespaceURI === "http://www.w3.org/2000/svg") {
    for (const attr of ["fill", "stroke"] as const) {
      const val = el.getAttribute(attr);
      if (val) {
        const parsed = parseColor(val);
        if (parsed) {
          el.setAttribute(attr, formatColor(adaptTextColor(parsed, currentBg)));
        }
      }
    }
  }

  // Recurse into children
  for (let i = 0; i < el.children.length; i++) {
    adaptElementTree(el.children[i], currentBg);
  }
}

/**
 * Prepares sanitized email HTML for rendering in either dark or light mode.
 *
 * - In **dark mode**: adapts `<style>` blocks, `bgcolor`, `<font color>`, and
 *   inline CSS styles to a cohesive dark palette while preserving brand banners,
 *   WCAG AA text contrast, and original images/logos.
 * - In **light mode**: strips `@media (prefers-color-scheme: dark)` blocks and
 *   scopes `body`/`html` rules to `.email-root` so the original light email
 *   renders accurately even when the OS prefers dark mode.
 */
export function adaptEmailHtmlForTheme(
  sanitizedHtml: string,
  renderDark: boolean,
): string {
  if (!sanitizedHtml) return "";

  const doc = new DOMParser().parseFromString(sanitizedHtml, "text/html");

  // Transform embedded <style> blocks
  doc.querySelectorAll("style").forEach((styleEl) => {
    if (styleEl.textContent) {
      styleEl.textContent = transformStylesheet(styleEl.textContent, renderDark);
    }
  });

  if (renderDark) {
    // Walk body children with DARK_EMAIL_BG_RGB as base effective background
    for (let i = 0; i < doc.body.children.length; i++) {
      adaptElementTree(doc.body.children[i], DARK_EMAIL_BG_RGB);
    }
  }

  const headStyles = Array.from(doc.head.querySelectorAll("style"))
    .map((el) => el.outerHTML)
    .join("");
  return `${headStyles}${doc.body.innerHTML}`;
}
