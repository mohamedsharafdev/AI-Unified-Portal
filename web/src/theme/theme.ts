import { type CSSVariablesResolver, createTheme, type MantineColorsTuple, rem } from '@mantine/core';

/**
 * Design system tokens, version 2 (Union Coop look; reference: the "Services Portal design system" artifact).
 *
 * Character: confident and welcoming, legible in Arabic and English. Union blue
 * for actions and focus, the logo's teal and gold as accents, a deep navy brand
 * banner, cool neutral surfaces, colour for meaning (state, SLA, errors). Every
 * token lives here; components never hard-code colours, sizes or spacing.
 *
 * Type: IBM Plex Sans and IBM Plex Sans Arabic, designed as one family, so both
 * scripts share proportions and weight. Self-hosted (no font CDN).
 * Spacing: 4 px grid. Radius: soft, not round.
 */

// Union blue (the logo's wordmark and blue ring): primary actions, links, focus ring, selected navigation.
const brand: MantineColorsTuple = ['#e8f1fb', '#d0e2f6', '#a2c4ec', '#70a4e2', '#4789d9', '#2c78d3', '#1a6dcc', '#0e5fb5', '#0a519e', '#0b3f7c'];

// Lagoon (the logo's teal ring): secondary accent, progress, positive highlights.
const lagoon: MantineColorsTuple = ['#e3f6f6', '#c4ebec', '#8fd6d8', '#5cc0c3', '#38adb1', '#2199a0', '#13878e', '#0b7177', '#065c62', '#03474c'];

// Gold (the logo's gold ring): small highlights on dark brand surfaces only, never text on white.
const gold: MantineColorsTuple = ['#fff8e1', '#ffefb3', '#fde485', '#f8d755', '#f2c824', '#e0b314', '#c39a0c', '#9c7a07', '#765b04', '#4f3c02'];

// Cool neutral for surfaces and text, matched to the blue.
const sand: MantineColorsTuple = ['#f5f7fb', '#eef2f7', '#e2e8f0', '#cbd5e1', '#a3afc0', '#7b8798', '#56627a', '#3f4a5c', '#273244', '#111a2b'];

/** Deep navy behind the welcome banner and other brand surfaces. */
export const NAVY = '#0b2a4f';

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 7, dark: 4 },
  colors: { brand, sand, lagoon, gold },
  white: '#ffffff',
  black: sand[9],
  fontFamily: "'IBM Plex Sans', 'IBM Plex Sans Arabic', system-ui, sans-serif",
  fontFamilyMonospace: "'IBM Plex Mono', ui-monospace, monospace",
  headings: {
    fontFamily: "'IBM Plex Sans', 'IBM Plex Sans Arabic', system-ui, sans-serif",
    fontWeight: '600',
    sizes: {
      h1: { fontSize: rem(28), lineHeight: '1.25' },
      h2: { fontSize: rem(22), lineHeight: '1.3' },
      h3: { fontSize: rem(18), lineHeight: '1.35' },
      h4: { fontSize: rem(16), lineHeight: '1.4' },
    },
  },
  fontSizes: {
    xs: rem(12),
    sm: rem(14),
    md: rem(15),
    lg: rem(17),
    xl: rem(20),
  },
  lineHeights: { xs: '1.4', sm: '1.5', md: '1.55', lg: '1.55', xl: '1.5' },
  spacing: { xs: rem(4), sm: rem(8), md: rem(16), lg: rem(24), xl: rem(32) },
  radius: { xs: rem(4), sm: rem(8), md: rem(14), lg: rem(20), xl: rem(28) },
  defaultRadius: 'sm',
  shadows: {
    xs: '0 1px 2px rgba(17, 26, 43, 0.05)',
    sm: '0 1px 2px rgba(17, 26, 43, 0.04), 0 4px 12px rgba(17, 26, 43, 0.06)',
    md: '0 8px 24px rgba(17, 26, 43, 0.10)',
    lg: '0 16px 40px rgba(11, 42, 79, 0.16)',
  },
  focusRing: 'auto',
  cursorType: 'pointer',
  components: {
    Button: { defaultProps: { radius: 'sm' } },
    Card: { defaultProps: { radius: 'md', withBorder: true, padding: 'lg', shadow: 'xs' } },
    Paper: { defaultProps: { radius: 'md' } },
    TextInput: { defaultProps: { size: 'md' } },
    Textarea: { defaultProps: { size: 'md', autosize: true, minRows: 3 } },
    NumberInput: { defaultProps: { size: 'md' } },
    Select: { defaultProps: { size: 'md', comboboxProps: { shadow: 'md' } } },
    MultiSelect: { defaultProps: { size: 'md' } },
    Badge: { defaultProps: { radius: 'sm', variant: 'light' } },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 300 } },
  },
});

/** Readable text per colour: 4.5:1 or better on white and on the colour's shade-0 tint (Mantine's green, teal and yellow are not dark enough). */
const READABLE_TEXT = (t: Parameters<CSSVariablesResolver>[0]): Record<string, string> => ({
  brand: t.colors.brand![8]!,
  sand: t.colors.sand![7]!,
  green: '#1e6b2f',
  red: t.colors.red![9]!,
  blue: t.colors.blue![9]!,
  teal: '#066a4c',
  lagoon: lagoon[8],
  yellow: '#7a5300',
});

/** Semantic tokens: what a colour means, so screens never pick colours. */
export const cssVariablesResolver: CSSVariablesResolver = (t) => ({
  variables: {
    '--app-header-height': rem(60),
    '--app-navbar-width': rem(264),
    '--app-content-max': rem(1200),
    '--app-navy': NAVY,
    // Brand banner: navy into Union blue, with a teal glow at the end side.
    '--app-hero-bg': `radial-gradient(120% 140% at 100% 0%, ${lagoon[5]}55 0%, transparent 55%), linear-gradient(120deg, ${NAVY} 0%, ${brand[8]} 70%, ${brand[6]} 100%)`,
  },
  light: {
    '--app-surface': t.white,
    '--app-canvas': t.colors.sand![0]!,
    '--app-border': t.colors.sand![2]!,
    '--app-text-muted': t.colors.sand![6]!,
    '--app-nav-active-bg': t.colors.brand![0]!,
    // Secondary text (field help, placeholders) meets WCAG AA contrast (about 5.6:1 on white).
    '--mantine-color-dimmed': t.colors.sand![6]!,
    '--mantine-color-placeholder': t.colors.sand![5]!,
    // Text of light and subtle variants (status badges, alerts, quiet buttons): a dark
    // shade of each colour, at least 4.5:1 on white and on the colour's own tint.
    ...Object.fromEntries(
      Object.entries(READABLE_TEXT(t)).flatMap(([c, v]) => [
        [`--mantine-color-${c}-light-color`, v],
        [`--mantine-color-${c}-text`, v],
        [`--mantine-color-${c}-light`, t.colors[c]![0]!],
      ]),
    ),
  },
  dark: {
    '--app-surface': t.colors.dark![7]!,
    '--app-canvas': t.colors.dark![8]!,
    '--app-border': t.colors.dark![4]!,
    '--app-text-muted': t.colors.dark![2]!,
    '--app-nav-active-bg': t.colors.dark![5]!,
  },
});

/** Task state → badge colour. One place, used by every list and page. */
export const STATE_COLOR: Record<string, string> = {
  draft: 'sand',
  open: 'brand',
  in_progress: 'blue',
  on_hold: 'yellow',
  resolved: 'teal',
  closed: 'green',
  cancelled: 'sand',
};

/** Approval outcome → colour. */
export const OUTCOME_COLOR: Record<string, string> = {
  approved: 'green',
  rejected: 'red',
  cancelled: 'sand',
};
