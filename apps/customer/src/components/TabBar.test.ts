import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native-reanimated', () => ({ default: {} }));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: vi.fn() }));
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

import { canCompactTabs, CART_BADGE_FEEDBACK, LTR_RAIL, shouldAnimateCartBadge, selectedTabOffset, tabCaptions, tabMenuMetrics, tabCapsuleX, shouldSlideTab } from './TabBar';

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
  it('keeps German Profile on screen and allows large accessibility text to scroll', () => {
    const de = ['Start', 'Entdecken', 'Warenkorb', 'Bestellungen', 'Profil'];
    for (const width of [320, 375, 390]) {
      const tabs = tabCaptions('de', de, width - 24, 1);
      expect(tabs.captions).toEqual(['Start', 'Suche', 'Korb', 'Bestellt', 'Profil']);
      expect(tabs.scrollable).toBe(false);
      expect(tabs.tabWidth * 5).toBeCloseTo(tabs.innerWidth);
    }
    expect(tabCaptions('de', de, 442, 1).captions).toEqual(de);
    expect(tabCaptions('de', de, 296, 2).scrollable).toBe(true);
  });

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

describe('sliding tab capsule', () => {
  const home = { index: 0, rtl: false, tabWidth: 71.2, innerWidth: 356 };
  const orders = { ...home, index: 3 };

  it('positions the capsule in the same physical column as all five buttons in both directions', () => {
    for (const width of [44, home.tabWidth, 147]) {
      for (let i = 0; i < 5; i++) {
        expect(tabCapsuleX(i, false, width)).toBeCloseTo(i * width);
        expect(tabCapsuleX(i, true, width)).toBeCloseTo((4 - i) * width);
      }
    }
  });

  it('keeps an enlarged selected tab inside the viewport after a focused scroll', () => {
    for (const rtl of [false, true]) {
      for (let i = 0; i < 5; i++) {
        const width = 151;
        const viewport = 280;
        const visibleX = tabCapsuleX(i, rtl, width) - selectedTabOffset(i, rtl, width, viewport);
        expect(visibleX).toBeGreaterThanOrEqual(0);
        expect(visibleX + width).toBeLessThanOrEqual(viewport);
      }
    }
  });

  it('animates navigation only, snapping for initial mount, reduced motion and new layout geometry', () => {
    expect(shouldSlideTab(home, orders, false)).toBe(true);
    expect(shouldSlideTab({ ...orders, rtl: true }, { ...home, rtl: true }, false)).toBe(true);
    expect(shouldSlideTab(home, orders, true)).toBe(false);
    expect(shouldSlideTab(home, home, false)).toBe(false);
    expect(shouldSlideTab({ ...home, index: -1 }, orders, false)).toBe(false);
    expect(shouldSlideTab(home, { ...orders, index: -1 }, false)).toBe(false);
    expect(shouldSlideTab(home, { ...orders, tabWidth: 144 }, false)).toBe(false);
    expect(shouldSlideTab(home, { ...orders, innerWidth: 326 }, false)).toBe(false);
    expect(shouldSlideTab(home, { ...orders, rtl: true }, false)).toBe(false);
  });
});

describe('compact navigation', () => {
  it('keeps labels with large type, assistive technology, reduced motion and long translations', () => {
    expect(canCompactTabs('ios', 1, false, false, false)).toBe(true);
    expect(canCompactTabs('ios', 1.3, false, false, false)).toBe(false);
    expect(canCompactTabs('ios', 1, true, false, false)).toBe(false);
    expect(canCompactTabs('ios', 1, false, true, false)).toBe(false);
    expect(canCompactTabs('ios', 1, false, false, true)).toBe(false);
    expect(canCompactTabs('android', 1, false, false, false)).toBe(false);
    expect(canCompactTabs('web', 1, false, false, false)).toBe(false);
  });
});
