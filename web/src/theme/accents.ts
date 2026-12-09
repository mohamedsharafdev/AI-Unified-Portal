import type { MantineColorsTuple } from '@mantine/core';

/**
 * Brand colours an organisation may choose in the Studio. Only the brand hue changes;
 * every other token stays the design system's. Each tuple keeps shades 6 to 9 at 5:1 or
 * better against white (checked with WCAG relative luminance), so buttons, links and
 * focus rings stay legible. Red, orange and yellow are left out: they mean errors and warnings.
 */
export const ACCENTS = {
  teal: ['#e8f4f4', '#cfe5e6', '#a0cbcd', '#6eb0b3', '#47999d', '#2e8a8f', '#1f7a80', '#14656b', '#0d545a', '#06434a'],
  blue: ['#edf2f8', '#d7e2ef', '#aec5df', '#86a9cf', '#628fc1', '#477cb6', '#316cad', '#1f5fa6', '#1a518d', '#164274'],
  green: ['#eef3f0', '#d9e4dc', '#b3caba', '#8daf97', '#6b9779', '#528662', '#3d774e', '#2c6b3f', '#255b36', '#1f4b2c'],
  plum: ['#f3eff4', '#e5dce7', '#cab8ce', '#b095b6', '#9976a0', '#875e90', '#794b83', '#6d3b78', '#5d3266', '#4c2954'],
  indigo: ['#eff0f6', '#dcddeb', '#b8bbd8', '#9598c4', '#757ab3', '#5d63a6', '#4a509b', '#3a4192', '#31377c', '#292d66'],
  slate: ['#f0f1f3', '#dce0e4', '#bac0c8', '#97a1ad', '#788595', '#617082', '#4d5f73', '#3e5167', '#354558', '#2b3948'],
} satisfies Record<string, MantineColorsTuple>;

export type Accent = keyof typeof ACCENTS;

export const isAccent = (v: unknown): v is Accent => typeof v === 'string' && v in ACCENTS;
