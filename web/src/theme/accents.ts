import type { MantineColorsTuple } from '@mantine/core';
import { HEX, paletteFrom } from './palette';

/**
 * Brand colours an organisation may choose in the Studio. Only the brand hue changes;
 * every other token stays the design system's. Each tuple keeps shades 6 to 9 at 5:1 or
 * better against white (checked with WCAG relative luminance), so buttons, links and
 * focus rings stay legible. Red, orange and yellow are left out: they mean errors and warnings.
 */
export const ACCENTS = {
  // Masar blue (the default since the Masar identity, 9 Dec 2026): navy frame, blue actions, gold highlights.
  masar: ['#eaf0fa', '#d3def3', '#a6bde6', '#7599d8', '#4d7acb', '#3466c0', '#2557b2', '#1b4797', '#163b7c', '#0f2a5c'],
  // Royal emerald: the default since the 9 Dec 2026 refresh (with the logo's gold for highlights).
  emerald: ['#e7f6f0', '#c9eadd', '#93d4ba', '#5cbd97', '#2fa57a', '#168c64', '#0b7553', '#075e44', '#054a36', '#033327'],
  teal: ['#e8f4f4', '#cfe5e6', '#a0cbcd', '#6eb0b3', '#47999d', '#2e8a8f', '#1f7a80', '#14656b', '#0d545a', '#06434a'],
  // Union blue (the logo's wordmark and blue ring).
  blue: ['#e8f1fb', '#d0e2f6', '#a2c4ec', '#70a4e2', '#4789d9', '#2c78d3', '#1a6dcc', '#0e5fb5', '#0a519e', '#0b3f7c'],
  green: ['#eef3f0', '#d9e4dc', '#b3caba', '#8daf97', '#6b9779', '#528662', '#3d774e', '#2c6b3f', '#255b36', '#1f4b2c'],
  plum: ['#f3eff4', '#e5dce7', '#cab8ce', '#b095b6', '#9976a0', '#875e90', '#794b83', '#6d3b78', '#5d3266', '#4c2954'],
  indigo: ['#eff0f6', '#dcddeb', '#b8bbd8', '#9598c4', '#757ab3', '#5d63a6', '#4a509b', '#3a4192', '#31377c', '#292d66'],
  slate: ['#f0f1f3', '#dce0e4', '#bac0c8', '#97a1ad', '#788595', '#617082', '#4d5f73', '#3e5167', '#354558', '#2b3948'],
  // Added 14 Dec 2026: made from one colour each by paletteFrom (same contrast rule).
  navy: paletteFrom('#1e3a8a').tuple,
  sky: paletteFrom('#0369a1').tuple,
  cyan: paletteFrom('#0e7490').tuple,
  forest: paletteFrom('#166534').tuple,
  olive: paletteFrom('#4d5a1a').tuple,
  violet: paletteFrom('#6d28d9').tuple,
  purple: paletteFrom('#7e22ce').tuple,
  magenta: paletteFrom('#a21caf').tuple,
  bronze: paletteFrom('#7c5a3a').tuple,
  charcoal: paletteFrom('#374151').tuple,
} satisfies Record<string, MantineColorsTuple>;

export type Accent = keyof typeof ACCENTS;

export const isAccent = (v: unknown): v is Accent => typeof v === 'string' && v in ACCENTS;

/** An organisation's own colour, saved as #rrggbb. */
export const isCustomAccent = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

/** The ten shades for a saved accent: a named one, or made from the organisation's own colour. */
export const shadesOf = (accent: string): MantineColorsTuple =>
  isAccent(accent) ? ACCENTS[accent] : isCustomAccent(accent) ? paletteFrom(accent).tuple : ACCENTS.masar;
