import { type CSSVariablesResolver, createTheme, type MantineColorsTuple, mergeThemeOverrides, rem } from '@mantine/core';
import { type Accent, ACCENTS } from './accents';

/**
 * Design system tokens (approved 8 Dec 2026; reference: the "Services Portal design system" artifact).
 *
 * Character: calm, institutional, legible in Arabic and English. One ink-teal
 * brand colour for actions and focus, warm neutral surfaces, colour used only
 * for meaning (state, SLA, errors). Every token lives here; components never
 * hard-code colours, sizes or spacing.
 *
 * Type: IBM Plex Sans and IBM Plex Sans Arabic, designed as one family, so both
 * scripts share proportions and weight. Self-hosted (no font CDN).
 * Spacing: 4 px grid. Radius: soft, not round.
 */

// Ink teal: primary actions, links, focus ring, selected navigation (an organisation may pick another accent).
const brand: MantineColorsTuple = ACCENTS.teal;

// Warm neutral for surfaces and text, slightly warmer than Mantine's grey.
const sand: MantineColorsTuple = ['#faf9f6', '#f3f1ec', '#e7e4dc', '#d6d2c7', '#b9b4a6', '#8f8a7c', '#6b6659', '#4f4b41', '#36332c', '#211f1a'];

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 7, dark: 4 },
  colors: { brand, sand },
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
  radius: { xs: rem(4), sm: rem(6), md: rem(10), lg: rem(14), xl: rem(20) },
  defaultRadius: 'sm',
  shadows: {
    xs: '0 1px 2px rgba(33, 31, 26, 0.06)',
    sm: '0 1px 3px rgba(33, 31, 26, 0.08), 0 1px 2px rgba(33, 31, 26, 0.04)',
    md: '0 4px 12px rgba(33, 31, 26, 0.08)',
  },
  focusRing: 'auto',
  cursorType: 'pointer',
  components: {
    Button: { defaultProps: { radius: 'sm' } },
    Card: { defaultProps: { radius: 'md', withBorder: true, padding: 'lg' } },
    Paper: { defaultProps: { radius: 'md' } },
    TextInput: { defaultProps: { size: 'md' } },
    Textarea: { defaultProps: { size: 'md', autosize: true, minRows: 3 } },
    NumberInput: { defaultProps: { size: 'md' } },
    Select: { defaultProps: { size: 'md', comboboxProps: { shadow: 'md' } } },
    MultiSelect: { defaultProps: { size: 'md' } },
    Autocomplete: { defaultProps: { size: 'md' } },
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
  yellow: '#7a5300',
});

/** Semantic tokens: what a colour means, so screens never pick colours. */
export const cssVariablesResolver: CSSVariablesResolver = (t) => ({
  variables: {
    '--app-header-height': rem(60),
    '--app-navbar-width': rem(264),
    '--app-content-max': rem(1120),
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
    // Field error text and borders: Mantine's default red is 3.3:1 on white; the readable red meets AA.
    '--mantine-color-error': READABLE_TEXT(t).red!,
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

/** The theme with the organisation's brand colour (one of the validated accents). */
export function themeFor(accent: Accent) {
  return accent === 'teal' ? theme : mergeThemeOverrides(theme, { colors: { brand: ACCENTS[accent] } });
}
