import type { MantineColorsTuple } from '@mantine/core';

/**
 * A full brand palette (ten shades, Mantine's order: lightest to darkest) from one colour.
 *
 * Shade 6 is the colour of buttons, links and focus rings. It is the chosen colour when
 * white text on it reads at {@link MIN_CONTRAST} or better; otherwise the colour is darkened,
 * keeping its hue and saturation, until it does (and `adjusted` says so). Shades 7 to 9
 * are darker still and shades 0 to 5 are the colour mixed with white, so tints keep the hue.
 */
export const MIN_CONTRAST = 5;

export const HEX = /^#[0-9a-f]{6}$/;

type Rgb = [number, number, number];

const toRgb = (hex: string): Rgb => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

const toHex = ([r, g, b]: Rgb) =>
  `#${[r, g, b]
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance. */
export const luminance = (hex: string) => {
  const [r, g, b] = toRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

/** WCAG contrast ratio of a colour against white. */
export const contrastOnWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);

const toHsl = ([r, g, b]: Rgb): [number, number, number] => {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
};

const fromHsl = (h: number, s: number, l: number): Rgb => {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
};

/** The colour, darkened in its own hue until white text on it reads at `ratio`. */
const darkenTo = (hex: string, ratio: number) => {
  const [h, s, l0] = toHsl(toRgb(hex));
  let out = hex;
  for (let l = l0; contrastOnWhite(out) < ratio && l > 0; l -= 0.01) out = toHex(fromHsl(h, s, Math.max(0, l)));
  return out;
};

const mix = (hex: string, to: Rgb, share: number) => {
  const c = toRgb(hex);
  return toHex([0, 1, 2].map((i) => c[i]! + (to[i]! - c[i]!) * share) as Rgb);
};

export interface Palette {
  tuple: MantineColorsTuple;
  /** The chosen colour was too light for white text and was darkened for shade 6. */
  adjusted: boolean;
  /** Red, orange or yellow: close to the colours that mean errors and warnings. */
  warm: boolean;
}

export function paletteFrom(input: string): Palette {
  const base = input.toLowerCase();
  const main = darkenTo(base, MIN_CONTRAST);
  const white: Rgb = [255, 255, 255];
  const black: Rgb = [0, 0, 0];
  const tints = [0.92, 0.84, 0.68, 0.5, 0.32, 0.16].map((share) => mix(main, white, share));
  // Darker shades: towards black, each at least as readable as the one before.
  const shades = [0.16, 0.32, 0.5].map((share) => darkenTo(mix(main, black, share), MIN_CONTRAST));
  const [h, s] = toHsl(toRgb(base));
  return {
    tuple: [...tints, main, ...shades] as unknown as MantineColorsTuple,
    adjusted: main !== base,
    warm: s > 0.35 && (h < 60 || h >= 340),
  };
}
