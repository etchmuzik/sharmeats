import { describe, expect, it } from 'vitest';
import { modifierOptionLabel, radioAccessibilityState } from './accessibility';

describe('radioAccessibilityState', () => {
  it('exposes an active radio as checked', () => {
    expect(radioAccessibilityState(true)).toEqual({ checked: true });
  });

  it('exposes an inactive radio as unchecked', () => {
    expect(radioAccessibilityState(false)).toEqual({ checked: false });
  });
});

describe('modifierOptionLabel', () => {
  it('announces the visible surcharge, discount, or unchanged option price', () => {
    expect(modifierOptionLabel('Crust', 'Gluten-free', 35, 'en')).toBe('Crust: Gluten-free, +EGP 35');
    expect(modifierOptionLabel('Size', 'Small', -5, 'en')).toBe('Size: Small, EGP -5');
    expect(modifierOptionLabel('Size', 'Regular', 0, 'en')).toBe('Size: Regular');
  });

  it('announces the surcharge using the active Arabic currency format', () => {
    const expected = new Intl.NumberFormat('ar-EG', {
      style: 'currency', currency: 'EGP', maximumFractionDigits: 0,
    }).format(25);
    expect(modifierOptionLabel('الإضافات', 'جبنة', 25, 'ar')).toBe(`الإضافات: جبنة, +${expected}`);
  });
});
