import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Animated: {
    Value: class {
      constructor(public value: number) {}
      setValue = vi.fn();
      stopAnimation = vi.fn();
    },
    sequence: vi.fn(),
    timing: vi.fn(),
  },
  AccessibilityInfo: {
    isReduceMotionEnabled: vi.fn(async () => false),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Text: 'Text',
  View: 'View',
}));

vi.mock('expo-router', () => ({ usePathname: vi.fn(), useRouter: vi.fn() }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: vi.fn() }));
vi.mock('../theme', () => ({
  font: { sizes: { xs: 12 }, weights: { bold: '700' } },
  radius: { pill: 999 },
  shadow: { nav: {} },
}));
const styleFactories = vi.hoisted(() => [] as ((colors: Record<string, string>) => Record<string, object>)[]);
vi.mock('../themeProvider', () => ({
  makeStyles: (factory: (colors: Record<string, string>) => Record<string, object>) => {
    styleFactories.push(factory);
    return () => factory({});
  },
  useThemeColors: vi.fn(),
}));
vi.mock('../haptics', () => ({ selection: vi.fn() }));
vi.mock('../store/cart', () => ({ useCart: vi.fn() }));
vi.mock('../hooks/useUnreadBadges', () => ({ useUnreadBadges: vi.fn() }));
vi.mock('../i18n', () => ({ useT: vi.fn() }));
vi.mock('./GlassSurface', () => ({ GlassSurface: 'GlassSurface' }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));
vi.mock('./PressableScale', () => ({ PressableScale: 'PressableScale' }));

import { CART_BADGE_FEEDBACK, LTR_RAIL, shouldAnimateCartBadge, selectedTabOffset, tabMenuMetrics } from './TabBar';

describe('tab rail direction', () => {
  // React Native Web strips `direction` from a stylesheet and logs a development
  // error whose toast covers bottom actions such as the item screen's Update button.
  it('keeps direction out of the stylesheet', () => {
    expect(styleFactories).toHaveLength(1);
    const styles = styleFactories[0]({});
    for (const [name, style] of Object.entries(styles)) {
      expect(style, name).not.toHaveProperty('direction');
    }
  });

  it('applies left-to-right rail coordinates inline', () => {
    expect(LTR_RAIL).toEqual({ direction: 'ltr' });
  });
});

describe('cart badge feedback', () => {
  it('uses a short, subtle feedback window', () => {
    expect(CART_BADGE_FEEDBACK).toEqual({
      peakScale: 1.08,
      riseDurationMs: 80,
      settleDurationMs: 120,
    });
  });

  it('animates only a newly added cart item when motion is allowed', () => {
    expect(shouldAnimateCartBadge(1, 2, false)).toBe(true);
    expect(shouldAnimateCartBadge(2, 2, false)).toBe(false);
    expect(shouldAnimateCartBadge(2, 1, false)).toBe(false);
  });

  it('does not animate cart feedback with Reduce Motion enabled', () => {
    expect(shouldAnimateCartBadge(1, 2, true)).toBe(false);
  });
});

describe('floating tab menu geometry', () => {
  it('fits five equal 44-point or larger targets without scrolling at standard size', () => {
    const { innerWidth, tabWidth, scrollable } = tabMenuMetrics(366, 1, 6);
    expect(scrollable).toBe(false);
    expect(tabWidth * 5).toBe(innerWidth);
    expect(tabWidth).toBeGreaterThanOrEqual(44);
    expect(tabMenuMetrics(1200, 1, 6).innerWidth).toBe(442);
  });

  it('keeps complete large or long translated labels reachable in a single row', () => {
    const enlarged = tabMenuMetrics(296, 2, 11);
    expect(enlarged.scrollable).toBe(true);
    expect(enlarged.tabWidth).toBeGreaterThan(140);
    expect(tabMenuMetrics(296, 1, 11).scrollable).toBe(true);
    expect(tabMenuMetrics(190, 1, 3).tabWidth).toBe(44);
  });

  it('centres a selected or focused tab, mirrored for Arabic at both ends', () => {
    expect(selectedTabOffset(0, false, 100, 300)).toBe(0);
    expect(selectedTabOffset(0, true, 100, 300)).toBe(200);
    expect(selectedTabOffset(2, true, 100, 300)).toBe(100);
    expect(selectedTabOffset(4, true, 100, 300)).toBe(0);
    expect(selectedTabOffset(4, false, 100, 300)).toBe(200);
  });
});
