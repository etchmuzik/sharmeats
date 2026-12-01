import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, ScrollView, View, Text, useWindowDimensions } from 'react-native';
import { useRouter, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radius } from '../theme';
import { makeStyles, useThemeScheme } from '../themeProvider';
import { navigationGlass } from '../lib/glassMaterial';
import { GlassSurface } from './GlassSurface';
import { selection } from '../haptics';
import { useCart } from '../store/cart';
import { useUnreadBadges } from '../hooks/useUnreadBadges';
import { formatLocalizedNumber, useT } from '../i18n';
import { MAIN_TABS, mainTabKeyForPath } from '../navigation/mainNavigation';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';
import { useSession } from '../store/session';

export const CART_BADGE_FEEDBACK = {
  peakScale: 1.08,
  riseDurationMs: 80,
  settleDurationMs: 120,
} as const;

export function shouldAnimateCartBadge(
  previousCount: number,
  currentCount: number,
  reduceMotion: boolean,
): boolean {
  return currentCount > previousCount && !reduceMotion;
}

const SIDE_MARGIN = 12;
const MATERIAL_PADDING = 4;
const MATERIAL_BORDER = 1;
const MAX_MENU_WIDTH = 452;

export function tabMenuMetrics(availableWidth: number, fontScale: number, longestLabel: number) {
  const innerWidth = Math.max(0, Math.min(MAX_MENU_WIDTH, availableWidth) - 2 * (MATERIAL_BORDER + MATERIAL_PADDING));
  const naturalWidth = Math.ceil(longestLabel * 6.2 * fontScale) + 6;
  const tabWidth = Math.max(44, naturalWidth, innerWidth / MAIN_TABS.length);
  return { innerWidth, tabWidth, scrollable: tabWidth * MAIN_TABS.length > innerWidth + 0.5 };
}

/** Keep the selected destination visible on narrow screens or with large type. */
export function selectedTabOffset(index: number, rtl: boolean, tabWidth: number, innerWidth: number) {
  const column = rtl ? MAIN_TABS.length - 1 - index : index;
  const maxOffset = Math.max(0, tabWidth * MAIN_TABS.length - innerWidth);
  return Math.max(0, Math.min(maxOffset, (column + 0.5) * tabWidth - innerWidth / 2));
}

export function TabBar({ onHeightChange }: { onHeightChange?: (height: number) => void } = {}) {
  const material = navigationGlass[useThemeScheme()];
  const styles = useStyles();
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const cartCount = useCart((s) => s.count());
  const unread = useUnreadBadges();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const scale = useRef(new Animated.Value(1)).current;
  const prevCount = useRef(cartCount);
  const [reduceMotion, setReduceMotion] = useState(true);
  const activeKey = mainTabKeyForPath(pathname);
  const { width, fontScale } = useWindowDimensions();
  const scroll = useRef<ScrollView>(null);
  const rtl = locale === 'ar';
  const availableWidth = width - insets.left - insets.right - 2 * SIDE_MARGIN;
  const longestLabel = Math.max(...MAIN_TABS.map(tab => Array.from(t(tab.tKey)).length));
  const { innerWidth, tabWidth, scrollable } = tabMenuMetrics(availableWidth, fontScale, longestLabel);
  const selectedIndex = MAIN_TABS.findIndex(tab => tab.key === activeKey);
  const reveal = useCallback((index: number) => {
    if (scrollable && index >= 0) {
      scroll.current?.scrollTo({ x: selectedTabOffset(index, rtl, tabWidth, innerWidth), animated: false });
    }
  }, [scrollable, rtl, tabWidth, innerWidth]);
  useEffect(() => { reveal(selectedIndex); }, [reveal, selectedIndex]);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(enabled);
      })
      .catch(() => {
        if (active) setReduceMotion(false);
      });

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => setReduceMotion(enabled),
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!reduceMotion) return;
    scale.stopAnimation();
    scale.setValue(1);
  }, [reduceMotion, scale]);

  useEffect(() => {
    if (shouldAnimateCartBadge(prevCount.current, cartCount, reduceMotion)) {
      scale.stopAnimation();
      scale.setValue(1);
      Animated.sequence([
        Animated.timing(scale, {
          toValue: CART_BADGE_FEEDBACK.peakScale,
          duration: CART_BADGE_FEEDBACK.riseDurationMs,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(scale, {
          toValue: 1,
          duration: CART_BADGE_FEEDBACK.settleDurationMs,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    }
    prevCount.current = cartCount;
  }, [cartCount, reduceMotion, scale]);

  return (
    <View pointerEvents="box-none" style={[styles.wrap, {
      left: insets.left + SIDE_MARGIN, right: insets.right + SIDE_MARGIN, bottom: Math.max(insets.bottom, 14),
    }]}>
      <View style={styles.shadow} onLayout={event => onHeightChange?.(event.nativeEvent.layout.height)}>
        <GlassSurface role="navigation" style={styles.material}>
          <ScrollView horizontal ref={scroll} scrollEnabled={scrollable}
            style={[styles.scroll, LTR_RAIL]} showsHorizontalScrollIndicator={false} bounces={false}
            contentContainerStyle={[styles.row, LTR_RAIL]}
            onContentSizeChange={() => reveal(selectedIndex)}>
            <View accessibilityRole="tablist" style={[styles.row, LTR_RAIL, rtl && styles.rowRtl]}>
              {MAIN_TABS.map((tab, index) => {
                const active = activeKey === tab.key;
                const count = tab.key === 'cart' ? cartCount : tab.key === 'orders' ? unread.orders :
                  tab.key === 'profile' ? unread.support : 0;
                const label = t(tab.tKey);
                const badgeText = count > 99 ? `${formatLocalizedNumber(99, locale)}+` : formatLocalizedNumber(count, locale);
                const badgeDescription = count > 0 ? (
                  tab.key === 'cart' ? t('orders.itemsCount', { n: count }) :
                    t(tab.key === 'orders' ? 'tabBar.unreadOrders' : 'tabBar.unreadSupport', { count })
                ) : undefined;
                const ink = active ? material.onSelected : material.ink;
                return (
                  <PressableScale key={tab.key} haptic="none"
                    accessibilityRole="tab" accessibilityLabel={badgeDescription ? `${label}, ${badgeDescription}` : label}
                    accessibilityState={{ selected: active }} aria-selected={active} onFocus={() => reveal(index)}
                    onPress={() => {
                      if (!active) selection();
                      router.replace(tab.path as never);
                    }}
                    style={[styles.tab, { width: tabWidth }, active && {
                      backgroundColor: material.selected, borderColor: material.selected,
                    }]}>
                    <View style={styles.icon}>
                      <Icon name={tab.icon} appearance="symbol" active={active} size={23} color={ink} />
                      {count > 0 && (
                        <Animated.View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                          style={[styles.badge, rtl ? styles.badgeLeft : styles.badgeRight,
                            tab.key === 'cart' && { transform: [{ scale }] }]}>
                          <Text accessible={false} maxFontSizeMultiplier={1.35} style={styles.badgeText}>{badgeText}</Text>
                        </Animated.View>
                      )}
                    </View>
                    <Text style={[styles.label, { color: ink }, active && styles.labelOn]}>{label}</Text>
                  </PressableScale>
                );
              })}
            </View>
          </ScrollView>
        </GlassSurface>
      </View>
    </View>
  );
}

// The rail keeps left-to-right scroll coordinates in every language; Arabic order
// comes from `rowRtl`. This stays an inline style: React Native Web rejects
// `direction` inside a stylesheet, strips it, and logs a development error.
export const LTR_RAIL = { direction: 'ltr' } as const;

const useStyles = makeStyles(colors => ({
  wrap: { position: 'absolute', alignItems: 'center' },
  shadow: {
    width: '100%', maxWidth: MAX_MENU_WIDTH, borderRadius: 34,
    boxShadow: '0 6px 15px rgba(17,43,28,0.20), 0 1px 3px rgba(17,43,28,0.11)',
  },
  material: { padding: MATERIAL_PADDING },
  scroll: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'stretch' },
  rowRtl: { flexDirection: 'row-reverse' },
  tab: {
    minHeight: 52, justifyContent: 'center', alignItems: 'center', paddingVertical: 4,
    borderRadius: radius.pill, borderWidth: 1, borderColor: 'transparent',
  },
  icon: { width: 25, height: 25, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 11, fontWeight: '600', textAlign: 'center', marginTop: 1 },
  labelOn: { fontWeight: '700' },
  badge: {
    position: 'absolute', top: -3, minWidth: 16, minHeight: 16, borderRadius: radius.pill,
    backgroundColor: colors.inkDeep, borderWidth: 1, borderColor: colors.onAccent,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3,
  },
  badgeRight: { right: -10 },
  badgeLeft: { left: -10 },
  badgeText: { color: colors.onAccent, fontSize: 10, fontWeight: font.weights.bold },
}));
