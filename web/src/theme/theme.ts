import { type CSSVariablesResolver, createTheme, type MantineColorsTuple, mergeThemeOverrides, rem } from '@mantine/core';
import { ACCENTS, shadesOf } from './accents';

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
const brand: MantineColorsTuple = ACCENTS.masar;

// Cool neutral for surfaces and text, matched to the brand and its deep frame ("sand" keeps its name for the components that use it).
const sand: MantineColorsTuple = ['#f4f6fa', '#eef1f6', '#e3e8ef', '#cdd5e0', '#a4afbf', '#7b8799', '#56627a', '#3f4a5c', '#273244', '#111a2b'];

// Red for rejections and destructive actions, deep enough that red text passes AA on the canvas too.
const red: MantineColorsTuple = ['#fdecec', '#f9d4d4', '#f0a8a8', '#e57b7b', '#d95656', '#c94040', '#b83232', '#a12a2a', '#862323', '#6b1b1b'];

// Approved: a deep, quiet green for one meaning only, a request or step that ended in approval (and work done or published).
const green: MantineColorsTuple = ['#e8f5ee', '#cfe9db', '#a3d4b9', '#74bd95', '#4ca878', '#2f9563', '#1f8254', '#176b45', '#125839', '#0c432b'];

// The logo's gold ring: counts and highlights on the deep frame only, never text on white.
const gold: MantineColorsTuple = ['#fdf6d6', '#fbeeb0', '#f7e083', '#f2d052', '#e0b400', '#c9a100', '#a88500', '#7a6200', '#5e4b00', '#3f3200'];

/** The frame (navigation, welcome card): the brand's darkest shade, deepened towards black. */
function frameOf(darkest: string): string {
  const n = parseInt(darkest.slice(1), 16);
  const f = (v: number) =>
    Math.round(v * 0.62)
      .toString(16)
      .padStart(2, '0');
  return `#${f(n >> 16)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 6, dark: 4 },
  // Six colours only (navy, blue, green for approved, gold, red, greys): Mantine's other hues map onto them, so no screen can drift.
  colors: {
    brand,
    sand,
    gold,
    red,
    green,
    teal: brand,
    blue: brand,
    cyan: brand,
    indigo: brand,
    violet: brand,
    grape: brand,
    yellow: gold,
    orange: gold,
    lime: gold,
    dark: ['#e6ecf7', '#c3cde0', '#9fb0cf', '#7a8db3', '#2f4570', '#24365a', '#1b2e52', '#12213d', '#0d1a34', '#0a1630'],
  },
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
    xs: rem(12.5),
    sm: rem(14),
    md: rem(15),
    lg: rem(17),
    xl: rem(20),
  },
  lineHeights: { xs: '1.4', sm: '1.5', md: '1.55', lg: '1.55', xl: '1.5' },
  spacing: { xs: rem(4), sm: rem(8), md: rem(16), lg: rem(24), xl: rem(32) },
  radius: { xs: rem(4), sm: rem(8), md: rem(12), lg: rem(18), xl: rem(24) },
  defaultRadius: 'sm',
  // Layered, "raised" shadows (Masar): cards sit on the canvas like solid tiles, menus float above.
  shadows: {
    xs: '0 1px 1px rgba(15, 42, 92, 0.04), 0 2px 4px rgba(15, 42, 92, 0.05)',
    sm: '0 1px 1px rgba(15, 42, 92, 0.04), 0 2px 4px rgba(15, 42, 92, 0.05), 0 8px 16px -4px rgba(15, 42, 92, 0.10), 0 20px 32px -12px rgba(15, 42, 92, 0.12)',
    md: '0 4px 8px rgba(15, 42, 92, 0.08), 0 24px 48px -8px rgba(15, 42, 92, 0.25)',
    lg: '0 4px 8px rgba(15, 42, 92, 0.08), 0 28px 56px -12px rgba(15, 42, 92, 0.35)',
  },
  focusRing: 'auto',
  cursorType: 'pointer',
  components: {
    Button: { defaultProps: { radius: 'sm' } },
    Card: { defaultProps: { radius: 'md', withBorder: true, padding: 'lg', shadow: 'sm' } },
    Paper: { defaultProps: { radius: 'md' } },
    TextInput: { defaultProps: { size: 'md' } },
    Textarea: { defaultProps: { size: 'md', autosize: true, minRows: 3 } },
    NumberInput: { defaultProps: { size: 'md' } },
    Select: { defaultProps: { size: 'md', comboboxProps: { shadow: 'md' } } },
    MultiSelect: { defaultProps: { size: 'md' } },
    Autocomplete: { defaultProps: { size: 'md' } },
    // Badges (request states and tags) read as words, not shouting: normal case, 12.5px at the default size.
    Badge: {
      defaultProps: { radius: 'sm', variant: 'light' },
      vars: () => ({ root: { '--badge-fz-sm': rem(12), '--badge-fz-md': rem(12.5), '--badge-fz-lg': rem(14) } }),
      styles: { root: { textTransform: 'none', letterSpacing: 0, fontWeight: 600 } },
    },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 300 } },
  },
});

/** Readable text per colour: 4.5:1 or better on white and on the colour's shade-0 tint (Mantine's green, teal and yellow are not dark enough). */
const READABLE_TEXT = (t: Parameters<CSSVariablesResolver>[0]): Record<string, string> => ({
  brand: t.colors.brand![7]!,
  sand: t.colors.sand![7]!,
  green: t.colors.green![7]!,
  red: t.colors.red![9]!,
  blue: t.colors.brand![7]!,
  teal: t.colors.brand![7]!,
  yellow: t.colors.gold![7]!,
});

/** Semantic tokens: what a colour means, so screens never pick colours. */
export const cssVariablesResolver: CSSVariablesResolver = (t) => ({
  variables: {
    '--app-header-height': rem(68),
    '--app-navbar-width': rem(264),
    // Motion: one easing curve and three durations for the whole portal (reduced motion turns them off).
    '--app-ease': 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    '--app-dur-1': '120ms',
    '--app-dur-2': '200ms',
    '--app-dur-3': '280ms',
    '--app-gold': t.colors.gold![4]!,
    '--app-gold-ink': t.colors.gold![7]!,
    '--app-danger': '#b83232',
    '--app-content-max': rem(1200),
    // The frame (navy): Masar's darkest blue as it is; other accents deepen theirs towards black.
    '--app-navy': t.colors.brand![9]! === '#0f2a5c' ? '#0f2a5c' : frameOf(t.colors.brand![9]!),
    // The welcome card: the frame into the brand colour, with a soft light at the far end (mirrors in RTL via the component).
    '--app-hero-bg': `radial-gradient(90% 120% at 100% 0%, ${t.colors.brand![4]!}66 0%, transparent 60%), linear-gradient(115deg, ${frameOf(t.colors.brand![9]!)} 0%, ${t.colors.brand![8]!} 62%, ${t.colors.brand![6]!} 100%)`,
    '--app-hero-bg-rtl': `radial-gradient(90% 120% at 0% 0%, ${t.colors.brand![4]!}66 0%, transparent 60%), linear-gradient(245deg, ${frameOf(t.colors.brand![9]!)} 0%, ${t.colors.brand![8]!} 62%, ${t.colors.brand![6]!} 100%)`,
  },
  light: {
    '--app-surface': t.white,
    '--app-canvas': '#eef1f6',
    '--app-topbar': 'rgba(255, 255, 255, 0.82)',
    '--app-row-hover': '#f6f8fd',
    '--app-row-selected': '#eef3fc',
    '--app-card-border': '#e6eaf1',
    '--app-lines': '#2557b2',
    // The one long decorative line behind every screen: quiet grey, so gold means "look here" only.
    '--app-line-accent': t.colors.sand![4]!,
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
  // Dark: deep navy surfaces (not grey), the same blue and gold, softer lines.
  dark: {
    '--app-surface': '#12213d',
    '--app-canvas': '#0a1630',
    '--app-topbar': 'rgba(13, 26, 52, 0.85)',
    '--app-border': '#24365a',
    '--app-border-strong': '#2f4570',
    '--app-card-border': '#1f3155',
    '--app-text-muted': '#9fb0cf',
    '--app-nav-active-bg': '#1b2e52',
    '--app-row-hover': '#16284a',
    '--app-row-selected': '#1a3160',
    '--app-lines': '#7599d8',
    '--app-line-accent': '#5a6f96',
    '--mantine-color-body': '#0a1630',
    '--mantine-color-text': '#e6ecf7',
    '--mantine-color-dimmed': '#9fb0cf',
    '--mantine-color-default': '#12213d',
    '--mantine-color-default-hover': '#1b2e52',
    '--mantine-color-default-border': '#2f4570',
  },
});

/** Task state → badge colour. One place, used by every list and page. */
export const STATE_COLOR: Record<string, string> = {
  draft: 'sand',
  open: 'brand',
  in_progress: 'blue',
  on_hold: 'yellow',
  resolved: 'green',
  closed: 'green',
  cancelled: 'sand',
};

/** Approval outcome → colour. */
export const OUTCOME_COLOR: Record<string, string> = {
  approved: 'green',
  rejected: 'red',
  cancelled: 'sand',
};

/** The theme with the organisation's brand colour (a named accent or its own #rrggbb, kept readable). */
export function themeFor(accent: string) {
  return accent === 'masar' ? theme : mergeThemeOverrides(theme, { colors: { brand: shadesOf(accent) } });
}
