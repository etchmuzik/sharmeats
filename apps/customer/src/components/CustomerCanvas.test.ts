import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {} },
  View: 'View',
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('../themeProvider', () => ({ useThemeColors: vi.fn(), useThemeScheme: vi.fn() }));

const { drawsCanvasWash } = await import('./CustomerCanvas');

describe('customer canvas wash', () => {
  it('draws the gradient wash on iOS and the web', () => {
    expect(drawsCanvasWash('ios')).toBe(true);
    expect(drawsCanvasWash('web')).toBe(true);
  });

  it('keeps Android on the plain theme field', () => {
    expect(drawsCanvasWash('android')).toBe(false);
  });
});
