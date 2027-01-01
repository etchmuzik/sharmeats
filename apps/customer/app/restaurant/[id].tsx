import { PurchaseNotice } from '../../src/components/PurchaseNotice';
import { isIndependentPurchase } from '../../src/lib/independentPurchase';
import { restaurantCuisineLabel, restaurantPromotionLabel } from '../../src/lib/catalogLanguage';
import { IconLabel } from '../../src/components/IconLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TextInput,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { GlassActionDock, GlassControl } from '../../src/components/GlassSurface';
import { FlagBadge } from '../../src/components/FlagBadge';
import { RxBadge } from '../../src/components/RxBadge';
import { OwnBrandBadge } from '../../src/components/OwnBrandBadge';
import { dishCaption } from '../../src/lib/dishIllustrations';
import { RestaurantLogo } from '../../src/components/RestaurantThumbnail';
import { MenuPhoto } from '../../src/components/MenuPhoto';
import { menuGroups } from '../../src/lib/menuDiscovery';
import { font, lightColors, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { Icon } from '../../src/components/Icon';
import { db } from '../../src/data';
import { useMenuStockRefresh } from '../../src/lib/useMenuStockRefresh';
import { useKeyboardVisible } from '../../src/lib/useKeyboardVisible';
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
  const keyboardVisible = useKeyboardVisible();
  const [cartBarHeight, setCartBarHeight] = useState(60);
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

  const [query, setQuery] = useState('');
  const [reviewsOpen, setReviewsOpen] = useState(false);
  const [menuReady, setMenuReady] = useState(false);
  const railHeight = useRef(0);
  const menuTop = useRef(0);
  // Scroll-to-section: the sticky tabs jump the list to a section's measured Y.
  const scrollRef = useRef<ScrollView>(null);
  const sectionY = useRef<Record<string, number>>({});

  // Short final sections cannot always reach the sticky rail. Keep an explicit
  // selection through its animated scroll until the customer scrolls manually.
  const selectedTarget = useRef<string | null>(null);
  const goToSection = (sectionId: string) => {
    tap();
    selectedTarget.current = sectionId;
    setActiveSection(sectionId);
    const y = sectionY.current[sectionId];
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, menuTop.current + y - railHeight.current), animated: true });
  };

  useEffect(() => {
    if (!id) return;
    if (restaurant?.id !== id) {
      setSections([]);
      setItems([]);
      setActiveSection('');
      setReviews([]);
      setReviewsOpen(false);
      setQuery('');
      setMenuReady(false);
    }
    track('restaurant_viewed', { restaurantId: id });
    setLoadError(false);
  }, [id, reloadKey]);

  useEffect(() => {
    if (!id || restaurant?.id !== id || restaurant.menuOnly) return;
    let current = true;
    db.restaurants
      .reviews(id, 10)
      // Body-less ratings feed the aggregate score, not the review rail — a
      // starred card with no words reads as filler.
      .then((rs) => { if (current) setReviews(rs.filter((rv) => !!rv.comment?.trim())); })
      .catch(() => { if (current) setReviews([]); });
    return () => { current = false; };
  }, [id, reloadKey, restaurant?.id, restaurant?.menuOnly]);

  // Poll the merchant independently so a menu failure cannot hide a closure.
  useMenuStockRefresh(id, reloadKey, () => db.restaurants.get(id), fresh => {
    setRestaurant(fresh);
    setLoadError(!fresh);
    return 30_000;
  }, () => {
    setLoadError(true);
    setRestaurant(previous => previous?.id === id ? { ...previous, availability: null } : null);
  });

  const [stockStale, setStockStale] = useState(false);
  useMenuStockRefresh(id, reloadKey, () => db.menus.forRestaurant(id), menu => {
    setStockStale(false);
    setMenuReady(true);
    setSections(menu.sections);
    setItems(menu.items);
    setActiveSection(current => menu.sections.some(s => s.id === current) ? current : menu.sections[0]?.id ?? '');
    return nextMenuStockRead(menu.items, Date.now());
  }, () => setStockStale(true));

  const vertical = restaurant?.verticalId;
  const groups = useMemo(() => menuGroups(sections, items, query, vertical), [sections, items, query, vertical]);
  const shownSection = groups.some(g => g.section.id === activeSection) ? activeSection : groups[0]?.section.id;
  const search = (value: string) => {
    selectedTarget.current = null;
    setQuery(value);
    setActiveSection('');
    scrollRef.current?.scrollTo({ y: value ? Math.max(0, menuTop.current - railHeight.current) : 0, animated: false });
  };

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

  const { menuOnly } = restaurant;
  const promotion = !menuOnly && restaurantPromotionLabel(restaurant.promo, locale);
  const searchHint = t(restaurant.verticalId === 'grocery' ? 'grocery.search' : 'menu.searchWithin');
  const showCartBar = !menuOnly && cartCount > 0 && cartRestaurantId === restaurant.id;

  // Gate ordering when the venue is closed. Without this, a customer can build a
  // full cart and only discover it's closed when place_order rejects with
  // MERCHANT_CLOSED at checkout. We still show the menu (browsing is fine), but
  // disable add-to-cart and surface a clear banner.
  const open = effectiveIsOpen(restaurant);

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.toolbar, dir.row, { paddingTop: insets.top + 6 }]}>
        <BackButton size={44} material="toolbar" />
        <View style={[styles.search, dir.row]}>
          <Icon name="search" size={18} color={colors.ink3} />
          <TextInput value={query} onChangeText={search} returnKeyType="search"
            placeholderTextColor={colors.ink3} placeholder={searchHint}
            accessibilityLabel={searchHint} style={[styles.input, dir.text]} />
          {!!query && <Pressable accessibilityLabel={t('browse.clearSearch')} accessibilityRole="button"
            hitSlop={8} onPress={() => search('')}><Icon name="close" size={19} /></Pressable>}
        </View>
        {!menuOnly && (
          <GlassControl
            onPress={() => {
              selection();
              toggleFav();
            }}
            haptic="none"
            size={44}
            role="toolbar"
            accessibilityState={{ selected: isFav }}
            accessibilityLabel={isFav ? t('fav.remove') : t('fav.add')}
          >
            <Icon name="favorite" active={isFav} size={22} color={isFav ? colors.red : colors.ink} />
          </GlassControl>
        )}
      </View>
      <ScrollView ref={scrollRef} stickyHeaderIndices={[1]} keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}
        onScrollBeginDrag={() => { selectedTarget.current = null; }}
        onTouchStart={() => { selectedTarget.current = null; }}
        onScroll={({ nativeEvent }) => {
          if (selectedTarget.current) return;
          const y = nativeEvent.contentOffset.y + railHeight.current - menuTop.current + 10;
          const section = groups.reduce((current, group) =>
            sectionY.current[group.section.id] <= y ? group.section.id : current, groups[0]?.section.id);
          if (section && section !== shownSection) setActiveSection(section);
        }}
        scrollEventThrottle={64}
        contentContainerStyle={{ paddingBottom: keyboardVisible ? 20 : (showCartBar ? cartBarHeight + 44 : 40) + insets.bottom }}>
        <View>
          {restaurant.logo ? (
            <View style={styles.logoHeader}>
              <RestaurantLogo key={restaurant.logo} uri={restaurant.logo} size={136}
                fallback={<Text accessible={false} style={styles.logoFallback}>{restaurant.name}</Text>} />
            </View>
          ) : !menuOnly && restaurant.verticalId !== 'food' && (
            <MenuPhoto uri={restaurant.coverImage} restaurant={restaurant} size={90} cover style={styles.hero} />
          )}
          <View style={styles.info}>
            <Text accessibilityRole="header" style={[styles.name, dir.text]}>{restaurant.name}</Text>
            <View style={[styles.subRow, dir.row]}>
              <Text style={styles.sub}>{restaurantCuisineLabel(restaurant, locale)}</Text>
              {!menuOnly && !isIndependentPurchase(restaurant.id) && restaurant.isOwnBrand && <OwnBrandBadge store={restaurant.verticalId !== 'food'} />}
            </View>

            {menuOnly ? (
              <View style={styles.guideBanner}>
                <Text style={[styles.guideTitle, dir.text]}>{t('restaurant.menuOnly')}</Text>
                <Text style={[styles.guideBody, dir.text]}>{t('restaurant.menuOnlyInfo')}</Text>
              </View>
            ) : (
              <>
                <PurchaseNotice restaurantId={restaurant.id} />
                <View style={[styles.stats, dir.row]}>
                  <Pressable style={styles.stat} disabled={!reviews.length} onPress={() => setReviewsOpen(v => !v)}
                    accessibilityRole={reviews.length ? 'button' : 'text'}
                    accessibilityState={reviews.length ? { expanded: reviewsOpen } : undefined}>
                    <IconLabel icon="star" size={17} style={styles.statV}>{formatNumber(restaurant.rating, locale)}</IconLabel>
                    <View style={[dir.row, { alignItems: 'center' }]}>
                      <Text style={[styles.statL, { flexShrink: 1 }]}>{t('restaurant.ratings', { count: restaurant.ratingCount })}</Text>
                      {!!reviews.length && <Icon name={reviewsOpen ? 'remove' : 'chevronDown'} size={14} />}
                    </View>
                  </Pressable>
                  <View style={[styles.stat, styles.statDivider]}>
                    <Text style={styles.statV}>{formatPrepTime(restaurant.prepTimeLow, restaurant.prepTimeHigh, locale)}</Text>
                    <Text style={styles.statL}>{t('menu.prepTime')}</Text>
                  </View>
                  <View style={[styles.stat, styles.statDivider]}>
                    <Text style={styles.statV}>{formatEgp(restaurant.deliveryFeeEgp, locale)}</Text>
                    <Text style={styles.statL}>{t('menu.deliveryEstimate')}</Text>
                  </View>
                </View>

                {promotion && (
                  <View style={styles.promoBanner}>
                    <IconLabel icon="promo" style={styles.promoText} numberOfLines={2}>{promotion}</IconLabel>
                  </View>
                )}

                {restaurant.minOrderEgp > 0 && <Text style={[styles.descr, dir.text]}>{t('menu.minimum', { amount: formatEgp(restaurant.minOrderEgp, locale) })}</Text>}
                {!isIndependentPurchase(restaurant.id) && !!restaurant.description && <Text style={[styles.descr, dir.text]}>{restaurant.description}</Text>}

                {!open && (
                  <View style={styles.closedBanner} accessibilityRole="alert">
                    <Text style={styles.closedTitle}>
                      {t(availabilityLabel(restaurant))}
                    </Text>
                    <Text style={styles.closedBody}>{restaurant.availability?.nextOpenAt
                      ? t('restaurant.reopensAt', { time: cairoTime(restaurant.availability.nextOpenAt, locale, true) })
                      : t(restaurant.availability === null || isIndependentPurchase(restaurant.id) ? 'restaurant.availabilityRetry' : 'restaurant.closedBanner')}</Text>
                    {restaurant.availability === null && <Pressable accessibilityRole="button" onPress={() => setReloadKey(n => n + 1)}>
                      <IconLabel icon="refresh" style={styles.closedTitle}>{t('common.retry')}</IconLabel>
                    </Pressable>}
                  </View>
                )}

                {/* Restaurant contact (phone/address) is intentionally NOT shown here:
                    customers should order through the platform, not call the venue
                    directly while browsing. The contact card lives on the order
                    tracking screen, available only once an order has been placed. */}

                {reviewsOpen && reviews.length > 0 && (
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
              </>
            )}
          </View>

          {stockStale && <Pressable accessibilityRole="button" onPress={() => setReloadKey(key => key + 1)} style={styles.retryBtn}>
            <IconLabel icon="refresh" style={styles.retryText}>{t('common.error')} · {t('common.retry')}</IconLabel>
          </Pressable>}
        </View>
        <View style={styles.menuNav} onLayout={e => { railHeight.current = e.nativeEvent.layout.height; }}>
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
            style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }} contentContainerStyle={{ gap: 18, paddingHorizontal: 20 }}>
            {groups.map(({ section: s }) => (
              <Pressable
                key={s.id}
                onPress={() => goToSection(s.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: shownSection === s.id }} aria-selected={shownSection === s.id}
                accessibilityLabel={s.name}
                style={styles.navTabWrap}>
                <Text style={[styles.navTab, shownSection === s.id && styles.navTabActive]}>{s.name}</Text>
                {shownSection === s.id && <View style={styles.navUnderline} />}
              </Pressable>
            ))}
          </ScrollView>
        </View>

        <View
          style={{ paddingHorizontal: 20, paddingTop: 12 }}
          onLayout={(e) => {
            menuTop.current = e.nativeEvent.layout.y;
          }}>
          {!groups.length && !stockStale && (
            <View style={styles.menuEmpty}>
              <Text style={styles.menuEmptyText}>{!menuReady ? t('common.loading') : query.trim() ? t('browse.emptyQuery', { query }) : t(menuOnly ? 'empty.generic.title' : 'menu.empty')}</Text>
            </View>
          )}
          {groups.map(({ section: sec, items: dishes }) => (
            <View
              key={sec.id}
              onLayout={(e) => {
                sectionY.current[sec.id] = e.nativeEvent.layout.y;
              }}
              style={{ marginBottom: 18 }}>
              <Text style={[styles.sectionH, dir.text]}>{sec.name}</Text>
              {dishes.map((it) => {
                const description = it.description || (!menuOnly && dishCaption(t, restaurant.slug, it.name));
                const content = (
                  <>
                    <View style={{ flex: 1, marginEnd: 12 }}>
                      <Text style={[styles.itemName, dir.text]}>{it.name}</Text>
                      {!!description && (
                        <Text style={[styles.itemDesc, dir.text]} numberOfLines={menuOnly ? undefined : 2}>{description}</Text>
                      )}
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
                    {(!menuOnly || !!it.image) && (
                      <View style={[styles.itemPh, !menuOnly && !open && { opacity: 0.5 }]}>
                        <MenuPhoto dishName={it.name} uri={it.image} restaurant={restaurant} size={40} style={{ width: '100%', height: '100%' }} />
                        {open && (
                          <View style={styles.addCircle}>
                            <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={17} color={colors.ink} />
                          </View>
                        )}
                      </View>
                    )}
                  </>
                );
                // A guide is a readable menu. Its entries have no order or customization screen.
                return menuOnly ? (
                  <View key={it.id} style={[styles.item, dir.row]}>{content}</View>
                ) : (
                  <Pressable
                    key={it.id}
                    onPress={() => router.push(`/item/${it.id}` as never)}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.item, dir.row, pressed && { opacity: 0.93 }]}>
                    {content}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        {showCartBar && keyboardVisible && renderCartBar()}
      </ScrollView>
      {showCartBar && !keyboardVisible && renderCartBar()}
    </View>
  );

  function renderCartBar() {
    const placement = keyboardVisible ? styles.inlineCart : [styles.fixedCart, { bottom: 24 + insets.bottom }];
    const shortBy = Math.max(0, (restaurant?.minOrderEgp ?? 0) - cartSubtotal);
    const label = t('restaurant.viewCart');
    const price = formatEgp(cartSubtotal, locale);
    const count = formatNumber(cartCount, locale);
    const hint = shortBy > 0 ? t('checkout.minOrderShort', { amount: formatEgp(shortBy, locale) }) : '';
    return (
      <View style={placement} onLayout={e => setCartBarHeight(e.nativeEvent.layout.height)}>
        {hint !== '' && (
          <View style={styles.minimum}>
            <IconLabel icon="warning" size={17} style={styles.minimumText}>{hint}</IconLabel>
          </View>
        )}
        <GlassActionDock
          testID="restaurant-view-cart"
          onPress={() => router.push('/(tabs)/cart')}
          accessibilityLabel={label}
          accessibilityHint={hint || undefined}
          accessibilityValue={{ text: `${count} · ${price}` }}
          style={styles.cta}>
          <View style={[styles.ctaContent, dir.row]}>
            <View style={[styles.ctaPrimary, dir.row]}>
              <View style={styles.ctaCount}>
                <Text style={styles.ctaCountText}>{count}</Text>
              </View>
              <IconLabel icon="cart" size={22} style={styles.ctaLabel}>{label}</IconLabel>
            </View>
            <Text style={[styles.ctaPrice, dir.text]}>{price}</Text>
          </View>
        </GlassActionDock>
      </View>
    );
  }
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
  toolbar: { backgroundColor: colors.surface, paddingBottom: 8, paddingHorizontal: 12, gap: 10, alignItems: 'center' },
  search: { flex: 1, borderRadius: radius.pill, paddingHorizontal: 12, gap: 8, backgroundColor: colors.bgSoft, alignItems: 'center' },
  input: { flex: 1, minHeight: 44, color: colors.ink, fontSize: font.sizes.lg },
  hero: { height: 130, width: '100%' },
  logoHeader: {
    backgroundColor: '#FFFFFF', minHeight: 168, padding: 16, alignItems: 'center', justifyContent: 'center',
  },
  logoFallback: { textAlign: 'center', color: lightColors.ink, fontSize: 24, fontWeight: font.weights.bold },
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
  info: { paddingHorizontal: 18, paddingVertical: 12 },
  name: { fontSize: 25, fontWeight: font.weights.extrabold, letterSpacing: -0.5, color: colors.ink },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  sub: { flexShrink: 1, color: colors.ink2, fontSize: font.sizes.lg },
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
  statV: { fontSize: font.sizes.lg, fontWeight: font.weights.extrabold, color: colors.ink },
  statL: { textAlign: 'center', fontSize: font.sizes.xs, color: colors.ink2, marginTop: 2, textTransform: 'uppercase', fontWeight: font.weights.bold, letterSpacing: 0.5 },
  descr: { fontSize: font.sizes.md, color: colors.ink2, lineHeight: 18, marginTop: 6 },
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
  guideBanner: { marginTop: 12, borderRadius: radius.lg, backgroundColor: colors.accentSoft, padding: 14, gap: 5 },
  guideTitle: { color: colors.accentText, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  guideBody: { color: colors.ink, fontSize: font.sizes.md, lineHeight: 20 },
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
    backgroundColor: colors.surface,
  },
  navTabWrap: { minHeight: 46, paddingTop: 11 },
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
  fixedCart: { position: 'absolute', left: 16, right: 16 },
  inlineCart: { marginHorizontal: 16 },
  cta: {
    borderRadius: radius.pill,
    overflow: 'hidden',
    ...shadow.card,
  },
  ctaContent: {
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 14,
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ctaPrimary: { flexShrink: 1, alignItems: 'center', gap: 10 },
  minimum: {
    backgroundColor: colors.amberSoft, alignSelf: 'center', borderRadius: radius.lg,
    paddingHorizontal: 14, paddingVertical: 9, marginBottom: 8, ...shadow.soft,
  },
  minimumText: { color: colors.ink, fontSize: font.sizes.md, fontWeight: font.weights.semibold },
  ctaCount: {
    minWidth: 26, minHeight: 26, paddingHorizontal: 5, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,253,250,0.18)',
  },
  ctaCountText: { color: colors.white, fontWeight: font.weights.bold, fontSize: font.sizes.base },
  ctaLabel: { flexShrink: 1, color: colors.white, fontWeight: font.weights.bold, fontSize: font.sizes.xl },
  ctaPrice: { color: colors.white, fontWeight: font.weights.extrabold, fontSize: font.sizes['2xl'] },
}));
