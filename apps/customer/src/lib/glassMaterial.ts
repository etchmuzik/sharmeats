export type GlassMaterialCapabilities = {
  platform: string;
  liquidGlassAvailable: boolean;
  glassEffectAPIAvailable: boolean;
  reduceTransparency: boolean;
  increaseContrast?: boolean;
};

export type GlassSurfaceRole = 'overlayControl' | 'toolbar' | 'actionDock' | 'navigation';

export function glassEffectStyleForRole(role: GlassSurfaceRole): 'clear' | 'regular' {
  return role === 'overlayControl' ? 'clear' : 'regular';
}

export function shouldUseNativeGlass({
  platform,
  liquidGlassAvailable,
  glassEffectAPIAvailable,
  reduceTransparency,
  increaseContrast = false,
}: GlassMaterialCapabilities): boolean {
  return platform === 'ios' && !reduceTransparency && !increaseContrast && liquidGlassAvailable && glassEffectAPIAvailable;
}

// A user-selected contrast mode, including forced colors, takes precedence over blur.
export const SOLID_MATERIAL_MEDIA =
  '(prefers-reduced-transparency: reduce), (prefers-contrast), (forced-colors: active)';

export function observeWebGlass(
  browser: Pick<Window, 'matchMedia'> & { CSS?: Pick<typeof CSS, 'supports'> },
  onChange: (available: boolean) => void,
): () => void {
  if (!browser.matchMedia || !browser.CSS?.supports ||
      !(browser.CSS.supports('backdrop-filter', 'blur(1px)') ||
        browser.CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))) {
    onChange(false);
    return () => {};
  }

  const preference = browser.matchMedia(SOLID_MATERIAL_MEDIA);
  const update = () => onChange(!preference.matches);
  update();
  if (preference.addEventListener) {
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }
  preference.addListener(update);
  return () => preference.removeListener(update);
}

// A light wash over dark artwork and a dark wash over light artwork both
// preserve the contrast of the navigation labels while the background moves.
export const navigationGlass = {
  light: {
    solid: '#EEF5E9', wash: 'rgba(241,249,235,0.76)', tint: 'rgba(237,246,229,0.34)',
    rim: 'rgba(255,255,250,0.94)', edge: '#B2C3AB',
    ink: '#294435', selected: '#28513B', onSelected: '#FFFDFA',
  },
  dark: {
    solid: '#203B2D', wash: 'rgba(22,47,34,0.80)', tint: 'rgba(24,54,38,0.46)',
    rim: 'rgba(201,226,191,0.36)', edge: '#5B7964',
    ink: '#ECF4E6', selected: '#CEE4C5', onSelected: '#1C3929',
  },
} as const;

// Keep a dark base behind white prices, even when the underlying photo is bright.
export function controlGlassTint(role: Exclude<GlassSurfaceRole, 'navigation'>, tone: 'light' | 'dark') {
  if (role === 'actionDock') return 'rgba(21,70,46,0.86)';
  if (role === 'toolbar') return tone === 'dark' ? 'rgba(31,59,43,0.56)' : 'rgba(231,241,222,0.42)';
  return tone === 'dark' ? 'rgba(15,38,26,0.61)' : 'rgba(247,247,235,0.68)';
}
