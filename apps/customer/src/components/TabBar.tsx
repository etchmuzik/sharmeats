import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Motion, { Easing as Curve, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { AccessibilityInfo, Animated, Easing, Platform, ScrollView, View, Text, useWindowDimensions } from 'react-native';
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
import { PressableScale, subscribeToReduceMotion } from './PressableScale';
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

// Keep the full destination names for screen readers and at larger widths.
export function tabCaptions(locale: string, labels: string[], width: number, scale: number) {
  const measure = (names: string[]) => tabMenuMetrics(width, scale, Math.max(...names.map(name => Array.from(name).length)));
  const metrics = measure(labels);
  if (locale !== 'de' || !metrics.scrollable) return { captions: labels, ...metrics };
  const compact: Partial<Record<typeof MAIN_TABS[number]['key'], string>> = {
    browse: 'Suche', cart: 'Korb', orders: 'Bestellt',
  };
  const captions = MAIN_TABS.map((tab, index) => compact[tab.key] ?? labels[index]);
  return { captions, ...measure(captions) };
}

export function tabCapsuleX(index: number, rtl: boolean, tabWidth: number) {
  return (rtl ? MAIN_TABS.length - 1 - index : index) * tabWidth;
}

type RailPosition = { index: number; rtl: boolean; tabWidth: number; innerWidth: number };

export function shouldSlideTab(previous: RailPosition, next: RailPosition, reduceMotion: boolean) {
  return !reduceMotion && previous.index >= 0 && next.index >= 0 && previous.index !== next.index &&
    previous.rtl === next.rtl && previous.tabWidth === next.tabWidth && previous.innerWidth === next.innerWidth;
}

/** Keep the selected destination visible on narrow screens or with large type. */
export function selectedTabOffset(index: number, rtl: boolean, tabWidth: number, innerWidth: number) {
  const left = tabCapsuleX(index, rtl, tabWidth);
  const maxOffset = Math.max(0, tabWidth * MAIN_TABS.length - innerWidth);
  return Math.max(0, Math.min(maxOffset, left + (tabWidth - innerWidth) / 2));
}

export function canCompactTabs(platform: string, fontScale: number, scrollable: boolean, reduceMotion: boolean, screenReader: boolean) {
  return platform === 'ios' && fontScale <= 1.15 && !scrollable && !reduceMotion && !screenReader;
}

export function TabBar({ compact = false, onHeightChange }: {
  compact?: boolean;
  onHeightChange?: (height: number) => void;
} = {}) {
  const scheme = useThemeScheme();
  const material = navigationGlass[scheme];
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
  const labels = MAIN_TABS.map(tab => t(tab.tKey));
  const { captions, innerWidth, tabWidth, scrollable } = tabCaptions(locale, labels, availableWidth, fontScale);
  const selectedIndex = MAIN_TABS.findIndex(tab => tab.key === activeKey);
  const reveal = useCallback((index: number) => {
    if (scrollable && index >= 0) {
      scroll.current?.scrollTo({ x: selectedTabOffset(index, rtl, tabWidth, innerWidth), animated: false });
    }
  }, [scrollable, rtl, tabWidth, innerWidth]);
  useEffect(() => { reveal(selectedIndex); }, [reveal, selectedIndex]);

  useEffect(() => subscribeToReduceMotion(setReduceMotion), []);

  const [screenReader, setScreenReader] = useState(true);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let current = true;
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', enabled => {
      current = false;
      setScreenReader(enabled);
    });
    void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      if (current) setScreenReader(enabled);
    }).catch(() => {});
    return () => { current = false; sub.remove(); };
  }, []);

  // Use a single progression for both the real tap targets and the clipped
  // transition foreground. Badges and artwork keep their original size.
  const eligible = canCompactTabs(Platform.OS, fontScale, scrollable, reduceMotion, screenReader);
  const minimized = compact && eligible;
  const collapse = useSharedValue(0);
  const column = tabCapsuleX(selectedIndex, rtl, 1);
  const position = useSharedValue(column);
  const previous = useRef({ index: selectedIndex, rtl, tabWidth, innerWidth });
  const [sliding, setSliding] = useState(false);
  useLayoutEffect(() => {
    collapse.value = eligible ? withTiming(minimized ? 1 : 0, {
      duration: 190, easing: Curve.out(Curve.cubic),
    }) : 0;
  }, [collapse, eligible, minimized]);
  useLayoutEffect(() => {
    const next = { index: selectedIndex, rtl, tabWidth, innerWidth };
    const animate = shouldSlideTab(previous.current, next, reduceMotion);
    previous.current = next;
    setSliding(animate);
    position.value = animate ? withTiming(column, {
      duration: 230, easing: Curve.bezier(0.22, 0.8, 0.28, 1),
    }, finished => {
      if (finished) scheduleOnRN(setSliding, false);
    }) : column;
  }, [column, position, innerWidth, reduceMotion, rtl, selectedIndex, tabWidth]);

  const count = MAIN_TABS.length;
  const framePadding = 2 * (MATERIAL_BORDER + MATERIAL_PADDING);
  const cell = useDerivedValue(() => tabWidth - Math.max(0, tabWidth - 53) * collapse.value);
  const frameStyle = useAnimatedStyle(() => ({
    width: (scrollable ? innerWidth : cell.value * count) + framePadding,
  }));
  const buttonStyle = useAnimatedStyle(() => ({
    width: cell.value, minHeight: 52 - 8 * collapse.value,
  }));
  const labelStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - collapse.value * 3),
    maxHeight: eligible ? 20 * (1 - collapse.value) : undefined,
  }));
  const pillStyle = useAnimatedStyle(() => ({
    width: cell.value, transform: [{ translateX: position.value * cell.value }],
  }));
  const inverseStyle = useAnimatedStyle(() => ({
    width: cell.value * count, transform: [{ translateX: -position.value * cell.value }],
  }));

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

  const tabs = MAIN_TABS.map((tab, index) => {
    const count = tab.key === 'cart' ? cartCount : tab.key === 'orders' ? unread.orders :
      tab.key === 'profile' ? unread.support : 0;
    const label = labels[index];
    const badgeText = count > 99 ? `${formatLocalizedNumber(99, locale)}+` : formatLocalizedNumber(count, locale);
    const badgeDescription = count > 0 ? (
      tab.key === 'cart' ? t('orders.itemsCount', { n: count }) :
        t(tab.key === 'orders' ? 'tabBar.unreadOrders' : 'tabBar.unreadSupport', { count })
    ) : undefined;
    return { ...tab, label, caption: captions[index], badgeText, count, badgeDescription, active: activeKey === tab.key };
  });

  const contents = (tab: typeof tabs[number], onCapsule: boolean) => {
    const darkSurface = onCapsule ? scheme === 'light' : scheme === 'dark';
    return <>
      <View style={[styles.icon, tab.key === 'profile' && darkSurface && styles.profileBackdrop]}>
        <Icon name={tab.icon} appearance="artwork" size={24} />
        {tab.count > 0 && (
          <Animated.View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={[styles.badge, rtl ? styles.badgeLeft : styles.badgeRight,
              tab.key === 'cart' && { transform: [{ scale }] }]}>
            <Text accessible={false} maxFontSizeMultiplier={1.35} style={styles.badgeText}>{tab.badgeText}</Text>
          </Animated.View>
        )}
      </View>
      <Motion.Text key={fontScale} numberOfLines={eligible ? 1 : undefined} style={[styles.label, labelStyle, { color: onCapsule ? material.onSelected : material.ink }, tab.active && styles.labelOn]}>
        {tab.caption}
      </Motion.Text>
    </>;
  };

  return (
    <View pointerEvents="box-none" style={[styles.wrap, {
      left: insets.left + SIDE_MARGIN, right: insets.right + SIDE_MARGIN, bottom: Math.max(insets.bottom, 14),
    }]}>
      <Motion.View style={[styles.shadow, frameStyle]} onLayout={event => {
        // Reserve the full label height throughout compaction. Changing content
        // insets under the finger would otherwise generate another scroll.
        const height = event.nativeEvent.layout.height;
        if (!minimized && height >= 62) onHeightChange?.(height);
      }}>
        <GlassSurface role="navigation" style={styles.material}>
          <ScrollView horizontal ref={scroll} scrollEnabled={scrollable}
            style={[styles.scroll, LTR_RAIL]} showsHorizontalScrollIndicator={false} bounces={false}
            contentContainerStyle={[styles.row, LTR_RAIL]}
            onContentSizeChange={() => reveal(selectedIndex)} keyboardShouldPersistTaps="handled">
            <View accessibilityRole="tablist" style={[styles.row, LTR_RAIL, rtl && styles.rowRtl]}>
              {/* The selection and its inverse foreground move on the same animation.
                  Clipping keeps each glyph legible on both sides of the moving edge.
                  Only the original buttons receive touches, focus and accessibility. */}
              {selectedIndex >= 0 && (
                <Motion.View pointerEvents="none" accessible={false} aria-hidden
                  importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
                  style={[styles.capsule, sliding && styles.moving, pillStyle, { backgroundColor: material.selected }]}>
                  {sliding && (
                    <Motion.View style={[styles.row, LTR_RAIL, rtl && styles.rowRtl, { flex: 1 }, inverseStyle]}>
                      {tabs.map(tab => (
                        <Motion.View key={tab.key} style={[styles.tab, buttonStyle]}>{contents(tab, true)}</Motion.View>
                      ))}
                    </Motion.View>
                  )}
                </Motion.View>
              )}
              {tabs.map((tab, index) => (
                <Motion.View key={tab.key} style={buttonStyle}>
                  <PressableScale testID={`tab-${tab.key}`} haptic="none"
                    accessibilityRole="tab"
                    accessibilityLabel={tab.badgeDescription ? `${tab.label}, ${tab.badgeDescription}` : tab.label}
                    accessibilityState={{ selected: tab.active }} aria-selected={tab.active} onFocus={() => reveal(index)}
                    onPress={() => {
                      if (!tab.active) selection();
                      router.replace(tab.path as never);
                    }}
                    style={[styles.tab, { flexGrow: 1 }]}>
                    {contents(tab, tab.active && !sliding)}
                  </PressableScale>
                </Motion.View>
              ))}
            </View>
          </ScrollView>
        </GlassSurface>
      </Motion.View>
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
  capsule: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: radius.pill, overflow: 'hidden' },
  moving: { zIndex: 1 },
  tab: {
    justifyContent: 'center', alignItems: 'center', paddingVertical: 4,
    borderRadius: radius.pill, borderWidth: 1, borderColor: 'transparent',
  },
  icon: { width: 25, height: 25, alignItems: 'center', justifyContent: 'center' },
  profileBackdrop: { borderRadius: radius.pill, backgroundColor: 'rgba(236,244,230,0.72)' },
  label: { alignSelf: 'stretch', fontSize: 11, fontWeight: '600', textAlign: 'center', marginTop: 1 },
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
