import type { KeyValueToken, Result } from './model.js';

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const parseHexByte = (hex: string): number | null => {
  if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
  const parsed = Number.parseInt(hex, 16);
  return Number.isNaN(parsed) ? null : parsed;
};

export const parseHexColor = (raw: string): Result<RgbColor> => {
  const trimmed = raw.trim();
  const normalized =
    /^#[0-9a-fA-F]{3}$/.test(trimmed)
      ? `#${trimmed.slice(1, 2)}${trimmed.slice(1, 2)}${trimmed.slice(2, 3)}${trimmed.slice(2, 3)}${trimmed.slice(3, 4)}${trimmed.slice(3, 4)}`
      : trimmed;
  if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) {
    return { kind: 'err', error: `Unsupported hex color format: ${raw}` };
  }
  const r = parseHexByte(normalized.slice(1, 3));
  const g = parseHexByte(normalized.slice(3, 5));
  const b = parseHexByte(normalized.slice(5, 7));
  if (r === null || g === null || b === null) {
    return { kind: 'err', error: `Invalid hex channel in color: ${raw}` };
  }
  return { kind: 'ok', value: { r, g, b } };
};

const channelToLinear = (channel255: number): number => {
  const srgb = channel255 / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
};

export const relativeLuminance = (color: RgbColor): number =>
  0.2126 * channelToLinear(color.r) +
  0.7152 * channelToLinear(color.g) +
  0.0722 * channelToLinear(color.b);

export const wcagContrastRatio = (fg: RgbColor, bg: RgbColor): number => {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
};

/**
 * Advisory APCA-W3 perceptual lightness contrast (Lc magnitude, 0..108)
 * for outdoor sunlight legibility review on mobile displays.
 */
export const apcaLightnessContrast = (text: RgbColor, bg: RgbColor): number => {
  const yTxt =
    0.2126729 * Math.pow(text.r / 255, 2.4) +
    0.7151522 * Math.pow(text.g / 255, 2.4) +
    0.072175 * Math.pow(text.b / 255, 2.4);
  const yBg =
    0.2126729 * Math.pow(bg.r / 255, 2.4) +
    0.7151522 * Math.pow(bg.g / 255, 2.4) +
    0.072175 * Math.pow(bg.b / 255, 2.4);
  const clampTxt = yTxt > 0.022 ? yTxt : yTxt + Math.pow(0.022 - yTxt, 1.414);
  const clampBg = yBg > 0.022 ? yBg : yBg + Math.pow(0.022 - yBg, 1.414);
  const sapc =
    clampBg > clampTxt
      ? (Math.pow(clampBg, 0.56) - Math.pow(clampTxt, 0.57)) * 1.14
      : (Math.pow(clampBg, 0.65) - Math.pow(clampTxt, 0.62)) * 1.14;
  return Math.abs(sapc) < 0.1 ? 0 : Math.abs(sapc) * 100;
};

export const lookupTokenColor = (
  tokens: readonly KeyValueToken[],
  key: string,
  depth = 0
): Result<RgbColor> => {
  if (depth > 8) {
    return { kind: 'err', error: `Cyclic token alias resolution for ${key}` };
  }
  const found = tokens.find((entry) => entry.key === key);
  if (found === undefined) {
    return { kind: 'err', error: `Missing token key: ${key}` };
  }
  const raw = found.value.trim();
  if (raw.startsWith('{') && raw.endsWith('}')) {
    const alias = raw.slice(1, -1).trim();
    return lookupTokenColor(tokens, alias, depth + 1);
  }
  return parseHexColor(raw);
};
