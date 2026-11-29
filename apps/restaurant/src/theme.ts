/**
 * Kitchen surfaces use warm paper, terracotta controls and a dark espresso masthead.
 * Read the active palette from themeProvider for both counter and night shifts.
 */

/**
 * What staff picked in the kitchen header. `system` follows the OS.
 *
 * Declared in this leaf module so both the persisted store and the theme
 * provider can import it without an import cycle.
 */
export type ThemeMode = 'system' | 'light' | 'dark';

/** The scheme actually rendered, once `system` has been resolved. */
export type ColorScheme = 'light' | 'dark';

/**
 * Resolve the staff choice against what the OS reports.
 *
 * Lives here rather than in themeProvider so it is testable without importing
 * react-native (whose Flow-typed source vitest cannot parse).
 *
 * `system` is deliberately strict about what counts as dark: RN's
 * `useColorScheme()` can return null (value not yet known) or 'unspecified',
 * and treating either as dark would flash a dark frame on a light device during
 * the first render.
 */
export function resolveScheme(mode: ThemeMode, system: string | null | undefined): ColorScheme {
  if (mode === 'light' || mode === 'dark') return mode;
  return system === 'dark' ? 'dark' : 'light';
}

/** The token contract both palettes satisfy. */
export interface Palette {
  bg: string;
  bgSoft: string;
  sand: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  /** Terracotta fill carries a light label in either theme. */
  accent: string;
  /** For text and icons on the tinted surface or canvas. */
  accentDark: string;
  accentSoft: string;
  accentText: string;
  /** Fixed masthead pairing for restaurant identity and system chrome. */
  masthead: string;
  mastheadText: string;
  mastheadMuted: string;
  sea: string;
  coral: string;
  green: string;
  greenSoft: string;
  red: string;
  redSoft: string;
  amber: string;
  amberSoft: string;
  // Text-weight variants of the semantic trio. The values above are tuned for
  // BORDERS and FILLS, where WCAG requires only 3:1 — as small text they fail
  // AA badly (amber on amberSoft is 3.26:1, green on greenSoft 3.67:1, red on
  // redSoft 4.04:1, all against a 4.5:1 requirement). That matters most for the
  // things the kitchen must actually read: the wait timer, per-item notes like
  // "no onions", and the open/closed state — through steam, grease and glare.
  // Use these for any text or icon; keep the originals for borders and fills so
  // the visual language is unchanged.
  greenText: string;
  redText: string;
  amberText: string;
  star: string;
  /** Literal white — the Switch thumb, which rides a coloured track. */
  white: string;
  /** Card / panel background, lifted away from `bg` in both themes. */
  surface: string;
  /** Label or icon on a filled `accent` control. Near-white in both themes. */
  onAccent: string;
  /**
   * Label on any fill whose lightness INVERTS between themes — `green` (Accept)
   * and `red` (Confirm reject), the two decisive controls on a ticket.
   *
   * It cannot track `onAccent`: those fills are dark in light theme and LIGHT in
   * dark theme, so the fixed white label they used would disappear. Measured on
   * the dark theme: 8.32:1 on `green` and 7.49:1 on `red`, where a white label
   * scored 2.27:1 and 2.52:1.
   */
  onInk: string;
}

export const lightColors: Palette = {
  bg: '#f7f4ee',
  bgSoft: '#f0ece4',
  sand: '#eee5d8',
  ink: '#241f1a',
  ink2: '#574f46',
  ink3: '#6f655c',
  line: '#dfd8cc',
  accent: '#a6442e',
  accentDark: '#873824',
  accentSoft: '#f7e5d9',
  accentText: '#a6442e',
  masthead: '#30241e',
  mastheadText: '#fff8ee',
  mastheadMuted: '#decbb8',
  sea: '#246a70',
  coral: '#ff5a3c',
  green: '#216445',
  greenSoft: '#e2f1ea',
  red: '#c8412a',
  redSoft: '#ffe2dc',
  amber: '#b8791a',
  amberSoft: '#fbf2dd',
  greenText: '#1f6b45', // 5.54:1 on greenSoft, 6.37:1 on white
  redText: '#a8301c', //   5.53:1 on redSoft,   6.66:1 on white
  amberText: '#8a5a10', // 5.31:1 on amberSoft, 5.83:1 on white
  star: '#e8a317',
  white: '#fffdfa',
  surface: '#fffdfa',
  onAccent: '#fffdfa',
  onInk: '#fffdfa',
};

/** Night shift surfaces lift off a warm charcoal canvas. */
export const darkColors: Palette = {
  bg: '#100F0E',
  bgSoft: '#171615',
  sand: '#232120',
  ink: '#F4F1EC',
  ink2: '#B5AFA7',
  ink3: '#8B847C',
  line: '#2A2726',
  accent: '#a6442e',
  accentDark: '#ffbc9d',
  accentSoft: '#37251f',
  accentText: '#f6ac89',
  masthead: '#30241e',
  mastheadText: '#fff8ee',
  mastheadMuted: '#decbb8',
  sea: '#4FC3D9',
  coral: '#FF7A5C',
  green: '#4FBF85',
  greenSoft: '#12291E',
  red: '#FF7A63',
  redSoft: '#331713',
  amber: '#E0A340',
  amberSoft: '#2E2312',
  greenText: '#63CE96',
  redText: '#FF9179',
  amberText: '#E8B45C',
  star: '#E8A317',
  white: '#fffdfa',
  surface: '#1A1817',
  onAccent: '#fffdfa',
  onInk: '#100F0E',
};

/**
 * The light palette, kept as a named export for the handful of NON-component
 * modules that need a color outside React (and for tests). Anything that
 * renders must use `useThemeColors()` / `makeStyles()` instead, or it will be
 * stuck in light mode forever.
 */
export const colors = lightColors;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 14,
  xl: 16,
  xxl: 20,
  pill: 999,
} as const;

export const font = {
  weights: {
    regular: '400' as const,
    medium: '500' as const,
    semibold: '600' as const,
    bold: '700' as const,
    extrabold: '800' as const,
  },
  sizes: {
    xs: 11,
    sm: 12,
    base: 14,
    lg: 16,
    xl: 18,
    xxl: 22,
    xxxl: 28,
    huge: 36,
  },
} as const;
