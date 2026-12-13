import { describe, expect, it, vi } from 'vitest';
import { controlGlassTint, glassEffectStyleForRole, shouldUseNativeGlass, observeWebGlass, SOLID_MATERIAL_MEDIA, navigationGlass } from './glassMaterial';

describe('shouldUseNativeGlass', () => {
  const supportedIOS = {
    platform: 'ios',
    liquidGlassAvailable: true,
    glassEffectAPIAvailable: true,
    reduceTransparency: false,
  } as const;

  it('uses native glass only when the iOS APIs are fully available', () => {
    expect(shouldUseNativeGlass(supportedIOS)).toBe(true);
  });

  it('uses the solid fallback outside iOS', () => {
    expect(shouldUseNativeGlass({ ...supportedIOS, platform: 'android' })).toBe(false);
  });

  it('uses the solid fallback when the device disables transparency', () => {
    expect(shouldUseNativeGlass({ ...supportedIOS, reduceTransparency: true })).toBe(false);
  });

  it('stays solid with increased contrast', () => {
    expect(shouldUseNativeGlass({ ...supportedIOS, increaseContrast: true })).toBe(false);
  });

  it('uses the solid fallback when either native capability is unavailable', () => {
    expect(shouldUseNativeGlass({ ...supportedIOS, liquidGlassAvailable: false })).toBe(false);
    expect(shouldUseNativeGlass({ ...supportedIOS, glassEffectAPIAvailable: false })).toBe(false);
  });
});

describe('glassEffectStyleForRole', () => {
  it('keeps compact image and map controls clear while giving a floating action dock more legibility', () => {
    expect(glassEffectStyleForRole('overlayControl')).toBe('clear');
    expect(glassEffectStyleForRole('actionDock')).toBe('regular');
    expect(glassEffectStyleForRole('navigation')).toBe('regular');
    expect(glassEffectStyleForRole('toolbar')).toBe('regular');
    expect(controlGlassTint('toolbar', 'dark')).not.toEqual(controlGlassTint('toolbar', 'light'));
  });
});

describe('web navigation material', () => {
  it('stays opaque without backdrop filtering', () => {
    const change = vi.fn();
    const matchMedia = vi.fn();
    observeWebGlass({ CSS: { supports: () => false }, matchMedia }, change)();
    expect(change).toHaveBeenCalledWith(false);
    expect(matchMedia).not.toHaveBeenCalled();
  });

  it('uses either supported backdrop implementation and reacts immediately to accessibility changes', () => {
    const change = vi.fn();
    const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const matchMedia = vi.fn(() => media as unknown as MediaQueryList);
    const unsubscribe = observeWebGlass({ CSS: { supports: key => key === '-webkit-backdrop-filter' }, matchMedia }, change);
    expect(matchMedia).toHaveBeenCalledWith(SOLID_MATERIAL_MEDIA);
    expect(SOLID_MATERIAL_MEDIA).toContain('prefers-reduced-transparency');
    expect(SOLID_MATERIAL_MEDIA).toContain('prefers-contrast');
    expect(SOLID_MATERIAL_MEDIA).toContain('forced-colors');
    expect(change).toHaveBeenLastCalledWith(true);
    const listener = media.addEventListener.mock.calls[0][1];
    media.matches = true;
    listener();
    expect(change).toHaveBeenLastCalledWith(false);
    unsubscribe();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('preserves contrast for navigation text over the least favourable scrolling background', () => {
    const rgb = (hex: string) => [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16));
    const luminance = (channels: number[]) => channels.map(v => v / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      .reduce((value, v, i) => value + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a: number[], b: number[]) => {
      const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (light + 0.05) / (dark + 0.05);
    };
    // Worst case for a primary button is a white photo beneath the tint.
    const [red, green, blue, alpha] = controlGlassTint('actionDock', 'dark').match(/[\d.]+/g)!.map(Number);
    const dock = [red, green, blue].map(v => v * alpha + 255 * (1 - alpha));
    expect(contrast(rgb('#FFFDFA'), dock)).toBeGreaterThanOrEqual(4.5);
    for (const [mode, material] of Object.entries(navigationGlass)) {
      const [r, g, b, opacity] = material.wash.match(/[\d.]+/g)!.map(Number);
      const underlay = mode === 'light' ? 0 : 255;
      const composite = [r, g, b].map(v => v * opacity + underlay * (1 - opacity));
      expect(contrast(rgb(material.ink), composite)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(material.ink), rgb(material.solid))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(material.onSelected), rgb(material.selected))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
