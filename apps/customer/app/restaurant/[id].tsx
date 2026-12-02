import { restaurantCuisineLabel, restaurantPromotionLabel } from '../../src/lib/catalogLanguage';
import { IconLabel } from '../../src/components/IconLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { GlassActionDock, GlassControl } from '../../src/components/GlassSurface';
import { FlagBadge } from '../../src/components/FlagBadge';
import { RxBadge } from '../../src/components/RxBadge';
import { OwnBrandBadge } from '../../src/components/OwnBrandBadge';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { Icon } from '../../src/components/Icon';
import { LinearGradient } from 'expo-linear-gradient';
import { db } from '../../src/data';
import { useMenuStockRefresh } from '../../src/lib/useMenuStockRefresh';
import { nextMenuStockRead } from '../../src/lib/menuStockRefresh';
import type { MenuItem, MenuSection, Restaurant, Review } from '../../src/data/types';
import { formatEgp, formatNumber, formatPrepTime } from '../../src/lib/format';
import { useT } from '../../src/i18n';
import { useDirection } from '../../src/lib/direction';
import { useCart } from '../../src/store/cart';
import { tap, selection } from '../../src/haptics';
import { useFavorite } from '../../src/lib/favorites';
import { effectiveIsOpen, availabilityLabel, cairoTime } from '../../src/lib/openHours';
import { track } from '../../src/lib/analytics';
import { useSession } from '../../src/store/session';

export default function RestaurantDetail() {
  const colors = useThemeColors();
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [sections, setSections] = useState<MenuSection[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [activeSection, setActiveSection] = useState<string>('');
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const { isFav, toggle: toggleFav } = useFavorite(id ?? '');

  const cartCount = useCart((s) => s.count());
  const cartSubtotal = useCart((s) => s.subtotal());
  const cartRestaurantId = useCart((s) => s.restaurantId);

  const scrollY = useRef(new Animated.Value(0)).current;
  // Scroll-to-section: the sticky tabs jump the list to a section's measured Y.
  const scrollRef = useRef<ScrollView>(null);
  const sectionY = useRef<Record<string, number>>({});

  const goToSection = (sectionId: string) => {
    tap();
    setActiveSection(sectionId);
    const y = sectionY.current[sectionId];
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  };

  useEffect(() => {
    if (!id) return;
    let current = true;
    if (restaurant?.id !== id) {
      setSections([]);
      setItems([]);
      setActiveSection('');
      setReviews([]);
    }
    track('restaurant_viewed', { restaurantId: id });
    setLoadError(false);
    // The two load-bearing calls MUST .catch: on flaky hotel wifi a rejection
    // otherwise leaves `restaurant` null forever and freezes the screen on
    // "Loading…" with no way out. On failure we show a retry view instead.
    db.restaurants
      .get(id)
      .then(fresh => { if (current) { setRestaurant(fresh); setLoadError(!fresh); } })
      .catch(() => { if (current) setLoadError(true); });
    db.restaurants
      .reviews(id, 10)
      // Body-less ratings feed the aggregate score, not the review rail — a
      // starred card with no words reads as filler.
      .then((rs) => { if (current) setReviews(rs.filter((rv) => !!rv.comment?.trim())); })
      .catch(() => { if (current) setReviews([]); });
    return () => { current = false; };
  }, [id, reloadKey]);

  const [stockStale, setStockStale] = useState(false);
  useMenuStockRefresh(id, reloadKey, () => db.menus.forRestaurant(id), menu => {
    setStockStale(false);
    setSections(menu.sections);
    setItems(menu.items);
    setActiveSection(current => menu.sections.some(s => s.id === current) ? current : menu.sections[0]?.id ?? '');
    return nextMenuStockRead(menu.items, Date.now());
  }, () => setStockStale(true));

  const itemsBySection = useMemo(() => {
    const map = new Map<string, MenuItem[]>();
    for (const s of sections) map.set(s.id, []);
    for (const i of items) map.get(i.sectionId)?.push(i);
    return map;
  }, [sections, items]);

  if (loadError && restaurant?.id !== id) {
    return (
      <View style={styles.loading}>
        <ThemedStatusBar />
        <View style={styles.loadNav}>
          <BackButton />
        </View>
        <Text style={styles.loadErrText}>{t('common.error')}</Text>
        <Pressable
          onPress={() => {
            tap();
            setLoadError(false);
            setReloadKey((k) => k + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
          style={styles.retryBtn}>
          <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
        </Pressable>
      </View>
    );
  }

  if (!restaurant || restaurant.id !== id) {
    return (
      <View style={styles.loading}>
        <ThemedStatusBar />
        <View style={styles.loadNav}>
          <BackButton />
        </View>
        <Text style={{ color: colors.ink3 }}>{t('common.loading')}</Text>
      </View>
    );
  }

  const promotion = restaurantPromotionLabel(restaurant.promo, locale);
  const showCartBar = cartCount > 0 && cartRestaurantId === restaurant.id;

  // Gate ordering when the venue is closed. Without this, a customer can build a
  // full cart and only discover it's closed when place_order rejects with
  // MERCHANT_CLOSED at checkout. We still show the menu (browsing is fine), but
  // disable add-to-cart and surface a clear banner.
  const open = effectiveIsOpen(restaurant);

  return (
    <View style={{ flex: 1 }}>
      <StatusBar style="light" />

      <Animated.ScrollView
        ref={scrollRef as never}
        showsVerticalScrollIndicator={false}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: true,
        })}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: showCartBar ? 120 : 40 + insets.bottom }}>
        <View style={styles.hero}>
          <Image source={{ uri: restaurant.coverImage }} style={styles.heroImg} />
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0)']}
            style={styles.heroFade}
          />
        </View>

        <View style={styles.info}>
          <Text style={styles.name}>{restaurant.name}</Text>
          <View style={styles.subRow}>
            <Text style={styles.sub}>{restaurantCuisineLabel(restaurant, locale)}</Text>
            {restaurant.isOwnBrand && <OwnBrandBadge />}
          </View>

          <View style={styles.stats}>
            <View style={styles.stat}>
              <IconLabel icon="star" size={17} style={styles.statV}>{formatNumber(restaurant.rating, locale)}</IconLabel>
              <Text style={styles.statL}>
                {t('restaurant.ratings', { count: restaurant.ratingCount })}
              </Text>
            </View>
            <View style={[styles.stat, styles.statDivider]}>
              <Text style={styles.statV}>{formatPrepTime(restaurant.prepTimeLow, restaurant.prepTimeHigh, locale)}</Text>
              <Text style={styles.statL}>{t('restaurant.toYourHotel')}</Text>
            </View>
            <View style={[styles.stat, styles.statDivider]}>
              <Text style={styles.statV}>{formatEgp(restaurant.deliveryFeeEgp, locale)}</Text>
              <Text style={styles.statL}>{t('restaurant.delivery')}</Text>
            </View>
          </View>

          {promotion && (
            <View style={styles.promoBanner}>
              <IconLabel icon="promo" style={styles.promoText} numberOfLines={2}>{promotion}</IconLabel>
            </View>
          )}

          <Text style={styles.descr}>{restaurant.description}</Text>

          {!open && (
            <View style={styles.closedBanner} accessibilityRole="alert">
              <Text style={styles.closedTitle}>
                {t(availabilityLabel(restaurant))}
              </Text>
              <Text style={styles.closedBody}>{restaurant.availability?.nextOpenAt
                ? t('restaurant.reopensAt', { time: cairoTime(restaurant.availability.nextOpenAt, locale, true) })
                : t(restaurant.availability === null ? 'restaurant.availabilityRetry' : 'restaurant.closedBanner')}</Text>
              {restaurant.availability === null && <Pressable accessibilityRole="button" onPress={() => setReloadKey(n => n + 1)}>
                <IconLabel icon="refresh" style={styles.closedTitle}>{t('common.retry')}</IconLabel>
              </Pressable>}
            </View>
          )}

          {/* Restaurant contact (phone/address) is intentionally NOT shown here:
              customers should order through the platform, not call the venue
              directly while browsing. The contact card lives on the order
              tracking screen, available only once an order has been placed. */}

          {reviews.length > 0 && (
            <View style={{ marginTop: 16 }}>
              <Text style={styles.reviewsTitle}>{t('restaurant.reviews')}</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10, paddingTop: 10 }}>
                {reviews.map((rv, i) => (
                  <View key={`${rv.reviewer}-${rv.reviewedAt}-${i}`} style={styles.reviewCard}>
                    <View style={styles.reviewHead}>
                      <View accessible accessibilityLabel={t('review.ratingValue', { label: t('review.food'), value: formatNumber(rv.ratingFood, locale) })} style={[styles.reviewStars, dir.row]}>
                        {Array.from({ length: Math.max(1, Math.min(5, rv.ratingFood)) }, (_, index) =>
                          <Icon key={index} name="star" size={14} color={colors.star} />)}
                      </View>
                      <Text style={styles.reviewName} numberOfLines={1}>
                        {rv.reviewer === 'Guest' ? t('profile.guest') : rv.reviewer}
                      </Text>
                    </View>
                    {rv.comment ? (
                      <Text style={styles.reviewBody} numberOfLines={3}>
                        {rv.comment}
                      </Text>
                    ) : (
                      <IconLabel icon="star" size={14} style={[styles.reviewBody, { color: colors.ink3 }]}>
                        {formatNumber(rv.ratingFood, locale)}/{formatNumber(5, locale)}
                      </IconLabel>
                    )}
                  </View>
                ))}
              </ScrollView>
            </View>
          )}
        </View>

        {stockStale && <Pressable accessibilityRole="button" onPress={() => setReloadKey(key => key + 1)} style={styles.retryBtn}>
          <IconLabel icon="refresh" style={styles.retryText}>{t('common.error')} · {t('common.retry')}</IconLabel>
        </Pressable>}
        <View style={styles.menuNav}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[dir.row, { gap: 18, paddingHorizontal: 20 }]}>
            {sections.map((s) => (
              <Pressable
                key={s.id}
                onPress={() => goToSection(s.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: activeSection === s.id }}
                accessibilityLabel={s.name}
                style={styles.navTabWrap}>
                <IconLabel icon={activeSection === s.id ? 'radioOn' : 'radioOff'} size={15}
                  style={[styles.navTab, activeSection === s.id && styles.navTabActive]}>{s.name}</IconLabel>
                {activeSection === s.id && <View style={styles.navUnderline} />}
              </Pressable>
            ))}
          </ScrollView>
        </View>

        <View
          style={{ paddingHorizontal: 20, paddingTop: 12 }}
          onLayout={(e) => {
            sectionY.current.__container = e.nativeEvent.layout.y;
          }}>
          {items.length === 0 && (
            <View style={styles.menuEmpty}>
              <Text style={styles.menuEmptyText}>{t('menu.empty')}</Text>
            </View>
          )}
          {sections.map((sec) => (
            <View
              key={sec.id}
              onLayout={(e) => {
                // Section Y is relative to its container; add the container's
                // offset to get the absolute scroll position.
                const containerTop = sectionY.current.__container ?? 0;
                sectionY.current[sec.id] = containerTop + e.nativeEvent.layout.y;
              }}
              style={{ marginBottom: 18 }}>
              <Text style={styles.sectionH}>{sec.name}</Text>
              {(itemsBySection.get(sec.id) ?? []).map((it) => (
                <Pressable
                  key={it.id}
                  onPress={() => router.push(`/item/${it.id}` as never)}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.item, dir.row, pressed && { opacity: 0.93 }]}>
                  <View style={{ flex: 1, marginEnd: 12 }}>
                    <Text style={styles.itemName}>{it.name}</Text>
                    <Text style={styles.itemDesc} numberOfLines={2}>
                      {it.description}
                    </Text>
                    <View style={styles.itemMeta}>
                      <Text style={styles.itemPrice}>{formatEgp(it.priceEgp, locale)}</Text>
                      {/* Sold-by unit. Meaningless for a burger, essential for
                          groceries: 48 EGP tells you nothing until you know
                          whether it buys 1 L or a 6-pack. */}
                      {it.unit && <Text style={styles.itemUnit}>/ {it.unit}</Text>}
                      {it.requiresPrescription && <RxBadge compact />}
                      {it.flags.map((f) => (
                        <FlagBadge key={f} flag={f} />
                      ))}
                    </View>
                  </View>
                  <View style={[styles.itemPh, !open && { opacity: 0.5 }]}>
                    {it.image ? (
                      <Image source={{ uri: it.image }} style={{ width: '100%', height: '100%' }} />
                    ) : (
                      <View style={styles.itemPhEmpty}>
                        <Icon name={restaurant.verticalId === 'pharmacy' ? 'pill' : restaurant.verticalId === 'grocery' ? 'basket' : 'mealReady'} size={26} color={colors.ink3} />
                      </View>
                    )}
                    {open && (
                      <View style={styles.addCircle}>
                        <Icon name="add" size={19} color={colors.ink} />
                      </View>
                    )}
                  </View>
                </Pressable>
              ))}
            </View>
          ))}
        </View>
      </Animated.ScrollView>

      <View style={[styles.heroNav, { top: insets.top + 6 }]}>
        <BackButton tint="light" material="glass" />
      </View>
      <GlassControl
        onPress={() => {
          selection();
          toggleFav();
        }}
        haptic="none"
        size={38}
        tone="dark"
        accessibilityState={{ selected: isFav }}
        accessibilityLabel={isFav ? t('fav.remove') : t('fav.add')}
        style={[styles.heroFav, { top: insets.top + 6 }]}>
        <Icon name="favorite" active={isFav} size={22} color={colors.onAccent} />
      </GlassControl>

      {showCartBar && (() => {
        const shortBy = Math.max(0, (restaurant?.minOrderEgp ?? 0) - cartSubtotal);
        const belowMin = shortBy > 0;
        const cartLabel = belowMin
          ? t('checkout.minOrderShort', { amount: formatEgp(shortBy, locale) })
          : t('restaurant.viewCart');
        const cartContent = (
          <View style={[styles.ctaContent, dir.row]}>
            <View style={[styles.ctaPrimary, dir.row]}>
              <View style={[styles.ctaCount, belowMin ? styles.ctaCountWarning : styles.ctaCountGlass]}>
                <Text style={[styles.ctaCountText, !belowMin && styles.ctaGlassText]}>
                  {formatNumber(cartCount, locale)}
                </Text>
              </View>
              <IconLabel icon={belowMin ? 'warning' : 'cart'} size={22}
                style={[styles.ctaLabel, !belowMin && styles.ctaGlassText]}>{cartLabel}</IconLabel>
            </View>
            <Text style={[styles.ctaPrice, !belowMin && styles.ctaGlassText, dir.text]}>{formatEgp(cartSubtotal, locale)}</Text>
          </View>
        );

        if (!belowMin) {
          return (
            <GlassActionDock
              testID="restaurant-view-cart"
              onPress={() => router.push('/(tabs)/cart')}
              accessibilityLabel={`${cartLabel}, ${formatEgp(cartSubtotal, locale)}`}
              accessibilityValue={{ text: `${formatNumber(cartCount, locale)} · ${formatEgp(cartSubtotal, locale)}` }}
              style={[styles.cta, { bottom: 24 + insets.bottom }]}>
              {cartContent}
            </GlassActionDock>
          );
        }

        return (
          <Pressable
            testID="restaurant-view-cart"
            onPress={() => router.push('/(tabs)/cart')}
            accessibilityRole="button"
            accessibilityLabel={`${cartLabel}, ${formatEgp(cartSubtotal, locale)}`}
            accessibilityValue={{ text: `${formatNumber(cartCount, locale)} · ${formatEgp(cartSubtotal, locale)}` }}
            style={[styles.cta, styles.ctaWarn, { bottom: 24 + insets.bottom }]}>
            {cartContent}
          </Pressable>
        );
      })()}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 32 },
  loadNav: { position: 'absolute', top: 56, left: 14 },
  loadErrText: { color: colors.ink2, fontSize: font.sizes.lg, textAlign: 'center', lineHeight: 24 },
  retryBtn: {
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.ink,
  },
  retryText: { color: colors.onInk, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  // Branded teal base so an unloaded/failed cover reads as an intentional tile
  // (the white BackButton + fade stay legible) rather than a dark void.
  hero: { height: 240, backgroundColor: colors.sea, position: 'relative' },
  heroImg: { width: '100%', height: '100%' },
  heroFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 120,
  },
  heroNav: { position: 'absolute', left: 14, zIndex: 10 },
  heroFav: { position: 'absolute', right: 14, zIndex: 10 },
  reviewsTitle: {
    fontSize: font.sizes.sm,
    color: colors.ink2,
    fontWeight: font.weights.bold,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  reviewCard: {
    width: 230,
    padding: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.bgSoft,
  },
  reviewHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  reviewStars: { alignItems: 'center', gap: 1 },
  reviewName: { color: colors.ink2, fontSize: font.sizes.sm, fontWeight: font.weights.semibold, flexShrink: 1 },
  reviewBody: { marginTop: 6, color: colors.ink, fontSize: font.sizes.md, lineHeight: 18 },
  info: { padding: 20, paddingTop: 18 },
  name: { fontSize: 28, fontWeight: font.weights.extrabold, letterSpacing: -0.5, color: colors.ink },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  sub: { color: colors.ink2, fontSize: font.sizes.lg },
  stats: {
    marginTop: 14,
    backgroundColor: colors.sand,
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  stat: { flex: 1, alignItems: 'center' },
  statDivider: { borderLeftWidth: 1, borderLeftColor: 'rgba(0,0,0,0.06)' },
  statV: { fontSize: font.sizes['2xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  statL: { fontSize: font.sizes.xs, color: colors.ink2, marginTop: 2, textTransform: 'uppercase', fontWeight: font.weights.bold, letterSpacing: 0.5 },
  descr: { fontSize: font.sizes.lg, color: colors.ink2, lineHeight: 20, marginTop: 14 },
  promoBanner: {
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.lg,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  promoText: { color: colors.accent, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  closedBanner: {
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.sand,
    borderWidth: 1,
    borderColor: colors.line,
  },
  closedTitle: { color: colors.ink, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  closedBody: { color: colors.ink2, fontSize: font.sizes.md, lineHeight: 18, marginTop: 4 },
  menuNav: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    paddingVertical: 12,
    backgroundColor: colors.surface,
  },
  navTabWrap: { paddingBottom: 6 },
  navTab: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink3 },
  navTabActive: { color: colors.ink },
  navUnderline: { height: 2, backgroundColor: colors.accent, marginTop: 6, borderRadius: 1 },
  sectionH: { fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold, color: colors.ink, marginBottom: 8, marginTop: 6, letterSpacing: -0.3 },
  menuEmpty: { paddingVertical: 48, alignItems: 'center', justifyContent: 'center' },
  menuEmptyText: { fontSize: font.sizes.lg, color: colors.ink3, textAlign: 'center', lineHeight: 24 },
  item: {
    flexDirection: 'row',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  itemName: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  itemDesc: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 4, lineHeight: 18 },
  itemMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' },
  itemPrice: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  itemUnit: { fontSize: font.sizes.md, color: colors.ink3, marginLeft: -2 },
  itemPh: { width: 84, height: 84, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgSoft, position: 'relative' },
  itemPhEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  addCircle: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.soft,
  },
  cta: {
    position: 'absolute',
    left: 16,
    right: 16,
    borderRadius: radius.xxl,
    overflow: 'hidden',
    ...shadow.card,
  },
  ctaContent: {
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ctaPrimary: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  ctaWarn: { backgroundColor: colors.amber },
  ctaCount: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaCountWarning: { backgroundColor: colors.onInkOverlay },
  ctaCountGlass: { backgroundColor: 'rgba(255,253,250,0.18)' },
  ctaCountText: { color: colors.onInk, fontWeight: font.weights.bold, fontSize: font.sizes.base },
  ctaLabel: { flexShrink: 1, color: colors.onInk, fontWeight: font.weights.bold, fontSize: font.sizes.xl },
  ctaPrice: { color: colors.onInk, fontWeight: font.weights.extrabold, fontSize: font.sizes['2xl'] },
  ctaGlassText: { color: colors.white },
}));
