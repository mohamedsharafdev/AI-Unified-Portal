/**
 * Brand colours a tenant may choose. Each is a design-system accent whose shade 7
 * (buttons, links, focus) keeps at least 4.5:1 contrast with white text and with the
 * white surface, so a tenant colour never breaks legibility. The web holds the shades.
 */
export const ACCENTS = [
  'masar',
  'emerald',
  'teal',
  'blue',
  'green',
  'plum',
  'indigo',
  'slate',
  'navy',
  'sky',
  'cyan',
  'forest',
  'olive',
  'violet',
  'purple',
  'magenta',
  'bronze',
  'charcoal',
] as const;
/** The organisation's own colour, #rrggbb; the web darkens it in its own hue where white text would not read. */
export const CUSTOM_ACCENT = /^#[0-9a-f]{6}$/;
export type Accent = (typeof ACCENTS)[number];
