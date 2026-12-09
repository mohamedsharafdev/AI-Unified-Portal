import { type CSSVariablesResolver, createTheme, type MantineColorsTuple, mergeThemeOverrides, rem } from '@mantine/core';
import { type Accent, ACCENTS } from './accents';

/**
 * Design system tokens (refreshed 9 Dec 2026 to the Union Coop look).
 *
 * Character: strong and assured, legible in Arabic and English. A deep frame
 * (navigation, welcome card) made from the brand colour, royal emerald for actions and
 * focus, the logo's gold for highlights on the frame, white cards on a cool light-grey
 * canvas, colour otherwise only for meaning (state, SLA, errors).
 * Every token lives here; components never hard-code colours, sizes or spacing.
 *
 * Type: IBM Plex Sans and IBM Plex Sans Arabic, designed as one family, so both
 * scripts share proportions and weight. Self-hosted (no font CDN).
 * Spacing: 4 px grid. Radius: soft, not round.
 */

// Royal emerald: primary actions, links, focus ring (an organisation may pick another accent).
const brand: MantineColorsTuple = ACCENTS.emerald;

// Cool neutral for surfaces and text, matched to the brand and its deep frame ("sand" keeps its name for the components that use it).
const sand: MantineColorsTuple = ['#f4f6fa', '#eef1f6', '#e3e8ef', '#cdd5e0', '#a4afbf', '#7b8799', '#56627a', '#3f4a5c', '#273244', '#111a2b'];

// The logo's gold ring: counts and highlights on the deep frame only, never text on white.
const gold: MantineColorsTuple = ['#fff8e1', '#ffefb3', '#fde485', '#f8d755', '#f2c824', '#e0b314', '#c39a0c', '#9c7a07', '#765b04', '#4f3c02'];

/** The frame (navigation, welcome card): the brand's darkest shade, deepened towards black. */
function frameOf(darkest: string): string {
  const n = parseInt(darkest.slice(1), 16);
  const f = (v: number) => Math.round(v * 0.62).toString(16).padStart(2, '0');
  return `#${f(n >> 16)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 7, dark: 4 },
  colors: { brand, sand, gold },
  white: '#ffffff',
  black: sand[9],
  fontFamily: "'IBM Plex Sans', 'IBM Plex Sans Arabic', system-ui, sans-serif",
  fontFamilyMonospace: "'IBM Plex Mono', ui-monospace, monospace",
  headings: {
    fontFamily: "'IBM Plex Sans', 'IBM Plex Sans Arabic', system-ui, sans-serif",
    fontWeight: '600',
    sizes: {
      h1: { fontSize: rem(26), lineHeight: '1.25' },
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
  radius: { xs: rem(4), sm: rem(8), md: rem(12), lg: rem(18), xl: rem(24) },
  defaultRadius: 'sm',
  shadows: {
    xs: '0 1px 2px rgba(17, 26, 43, 0.04), 0 1px 3px rgba(17, 26, 43, 0.04)',
    sm: '0 1px 2px rgba(17, 26, 43, 0.04), 0 4px 12px rgba(17, 26, 43, 0.06)',
    md: '0 8px 24px rgba(17, 26, 43, 0.10)',
    lg: '0 16px 40px rgba(11, 42, 79, 0.18)',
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
    '--app-content-max': rem(1200),
    '--app-navy': frameOf(t.colors.brand![9]!),
    // The welcome card: the frame into the brand colour, with a soft light at the far end (mirrors in RTL via the component).
    '--app-hero-bg': `radial-gradient(90% 120% at 100% 0%, ${t.colors.brand![4]!}66 0%, transparent 60%), linear-gradient(115deg, ${frameOf(t.colors.brand![9]!)} 0%, ${t.colors.brand![8]!} 62%, ${t.colors.brand![6]!} 100%)`,
    '--app-hero-bg-rtl': `radial-gradient(90% 120% at 0% 0%, ${t.colors.brand![4]!}66 0%, transparent 60%), linear-gradient(245deg, ${frameOf(t.colors.brand![9]!)} 0%, ${t.colors.brand![8]!} 62%, ${t.colors.brand![6]!} 100%)`,
  },
  light: {
    '--app-surface': t.white,
    '--app-canvas': t.colors.sand![0]!,
    '--app-border': t.colors.sand![2]!,
    '--app-border-strong': t.colors.sand![3]!,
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
  return accent === 'emerald' ? theme : mergeThemeOverrides(theme, { colors: { brand: ACCENTS[accent] } });
}
