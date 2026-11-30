export type GlassMaterialCapabilities = {
  platform: string;
  liquidGlassAvailable: boolean;
  glassEffectAPIAvailable: boolean;
  reduceTransparency: boolean;
};

export type GlassSurfaceRole = 'overlayControl' | 'actionDock' | 'navigation';

export function glassEffectStyleForRole(role: GlassSurfaceRole): 'clear' | 'regular' {
  return role === 'overlayControl' ? 'clear' : 'regular';
}

export function shouldUseNativeGlass({
  platform,
  liquidGlassAvailable,
  glassEffectAPIAvailable,
  reduceTransparency,
}: GlassMaterialCapabilities): boolean {
  return platform === 'ios' && !reduceTransparency && liquidGlassAvailable && glassEffectAPIAvailable;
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
    solid: '#EEF5E9', wash: 'rgba(241,249,235,0.76)', tint: 'rgba(220,240,211,0.52)',
    rim: 'rgba(255,255,250,0.94)', edge: '#B2C3AB',
    ink: '#294435', selected: '#28513B', onSelected: '#FFFDFA',
  },
  dark: {
    solid: '#203B2D', wash: 'rgba(22,47,34,0.80)', tint: 'rgba(24,54,38,0.56)',
    rim: 'rgba(201,226,191,0.36)', edge: '#5B7964',
    ink: '#ECF4E6', selected: '#CEE4C5', onSelected: '#1C3929',
  },
} as const;
