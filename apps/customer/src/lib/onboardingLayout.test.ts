import { describe, expect, it } from 'vitest';
import { onboardingHeroHeight, shouldStackOnboardingControls } from './onboardingLayout';

describe('onboarding cover', () => {
  it.each([[1_200, 256], [844, 256], [568, 223], [300, 210]])('leaves room for guest browsing and sign-in at a %i point viewport', (height, expected) => {
    expect(onboardingHeroHeight(height)).toBe(expected);
  });
});

describe('onboarding header and budget controls', () => {
  it('keeps a paired row at default text size on a compact phone', () => {
    expect(shouldStackOnboardingControls(320, 1)).toBe(false);
  });

  it('gives large text its own line on a phone', () => {
    expect(shouldStackOnboardingControls(375, 2)).toBe(true);
  });

  it('uses the available width after the safe area insets', () => {
    expect(shouldStackOnboardingControls(600, 2)).toBe(false);
    expect(shouldStackOnboardingControls(600 - 70, 2)).toBe(true);
  });
});
