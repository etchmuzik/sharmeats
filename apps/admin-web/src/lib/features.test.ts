import { describe, expect, it } from 'vitest';
import { menyoVisible } from './features';

describe('menyoVisible', () => {
  it('is off unless the build says exactly true', () => {
    expect(menyoVisible(undefined)).toBe(false);
    expect(menyoVisible('')).toBe(false);
    expect(menyoVisible('1')).toBe(false);
    expect(menyoVisible('false')).toBe(false);
    expect(menyoVisible('true')).toBe(true);
  });
});
