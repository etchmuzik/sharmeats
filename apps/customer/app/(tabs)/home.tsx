import { readWithDeadline } from '../../src/lib/readWithDeadline';
import { useTabsClearance, useTabsScroll } from '../../src/navigation/TabsScroll';
import { restaurantCuisineLabel, restaurantPromotionLabel } from '../../src/lib/catalogLanguage';
import { IconLabel } from '../../src/components/IconLabel';
import { useOrderAlert } from '../../src/components/OrderAlert';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { CuisineShortcuts } from '../../src/components/CuisineShortcuts';
import { CoastalWordmark } from '../../src/components/CoastalWordmark';
import { MoodShelf } from '../../src/components/MoodShelf';
import { BeachCover } from '../../src/components/BeachCover';
import { ActiveOrderBanner } from '../../src/components/ActiveOrderBanner';
import { isIndependentPurchase } from '../../src/lib/independentPurchase';
import { RestaurantCard } from '../../src/components/RestaurantCard';
import { HomeStoreCatalogues, useStoreCatalogues } from '../../src/components/StoreCatalogues';
import { ServiceShelf } from '../../src/components/ServiceShelf';
import { SkeletonRestaurantCard } from '../../src/components/SkeletonRestaurantCard';
import { EmptyState } from '../../src/components/EmptyState';
import { Icon } from '../../src/components/Icon';
import { db } from '../../src/data';
import { discover, mealPeriod, recentMeals } from '../../src/lib/discovery';
import { effectiveIsOpen, restaurantStatus } from '../../src/lib/openHours';
import { RestaurantThumbnail } from '../../src/components/RestaurantThumbnail';
import type { Restaurant, Order, SavedOrder } from '../../src/data/types';
import { formatLocalizedNumber, useT } from '../../src/i18n';
import { useInboxBadge } from '../../src/hooks/useInboxBadge';
import { useSponsoredPlacement } from '../../src/hooks/useSponsoredPlacement';
import { useDirection } from '../../src/lib/direction';
import { useSession } from '../../src/store/session';
import { useReorder } from '../../src/hooks/useReorder';
import { useStartLocatedAddress } from '../../src/hooks/useDeliveryLocation';
import { useDiscoveryLocation } from '../../src/hooks/DiscoveryLocation';
import { formatNumber, formatPrepTime } from '../../src/lib/format';
import { tap } from '../../src/haptics';
import { track } from '../../src/lib/analytics';

/**
 * Same predicate used in orders.tsx (Task 5): a saved-order line is unresolvable
 * if any modifier choice lacks an optionId (pre-mig-055 snapshots). Loading such
 * a line into the cart would silently drop the modifier and misprice the order.
 */
function hasUnresolvableMods(items: { modifierChoices?: { optionId?: string }[] }[]): boolean {
  return items.some((it) => (it.modifierChoices ?? []).some((c) => !c.optionId));
}

export default function HomeTab() {
  const owner = useSession(s => s.phone);
  // A guest sign-in can switch the tracked account while Home is mounted.
  // Recreate the personal shelves before loading that account's history.
  return <HomeContents key={owner ?? 'anonymous'} />;
}

function HomeContents() {
  const colors = useThemeColors();
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const onTabsScroll = useTabsScroll();
  const clearance = useTabsClearance();
  const t = useT();
  const showAlert = useOrderAlert();
  const inbox = useInboxBadge();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const [featured, setFeatured] = useState<Restaurant[]>([]);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [history, setHistory] = useState<Order[]>([]);
  const favoriteIds = useSession((s) => s.favoriteIds);
  const { address, hotel, origin, approximate, zone, refreshAddress } = useDiscoveryLocation();
  const [refreshing, setRefreshing] = useState(false);
  const [savedOrders, setSavedOrders] = useState<SavedOrder[]>([]);
  // Nearby list lifecycle: skeletons while loading, error + retry on failure,
  // EmptyState when the catalog is genuinely empty. Bumping reloadKey re-runs
  // every fetch effect (nearby list + rails) — that is the Retry path.
  const [nearbyLoading, setNearbyLoading] = useState(true);
  const [nearbyError, setNearbyError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const catalogues = useStoreCatalogues(reloadKey, true);
  const { review, checking: reordering } = useReorder('saved_preset');

  const [period, setPeriod] = useState(() => mealPeriod(new Date()));
  useFocusEffect(useCallback(() => {
    let current = true;
    setPeriod(mealPeriod(new Date()));
    db.savedOrders.list().then(list => { if (current) setSavedOrders(list); }).catch(() => {});
    db.orders.listPast().then(list => { if (current) setHistory(list); }).catch(() => {});
    return () => { current = false; };
  }, [reloadKey]));

  const refresh = () => { refreshAddress(); setRefreshing(true); setReloadKey(k => k + 1); };
  useEffect(() => {
    let current = true;
    readWithDeadline(() => db.restaurants.listFeatured()).then(rows => {
      if (current) setFeatured(rows.filter(effectiveIsOpen));
    }).catch(() => {});
    readWithDeadline(() => db.restaurants.list()).then(rows => {
      if (current) { setRestaurants(rows); setNearbyError(false); }
    }).catch(() => { if (current) setNearbyError(true); })
      .finally(() => { if (current) { setNearbyLoading(false); setRefreshing(false); } });
    return () => { current = false; };
  }, [reloadKey]);

  const hydrated = useSession(s => s.hydrated);
  const startLocatedAddress = useStartLocatedAddress();
  const optedIn = useSession(s => s.nearbySuggestionsEnabled);
  const ranked = useMemo(() => discover(restaurants, zone, origin, approximate), [restaurants, zone, origin, approximate]);
  const offers = ranked.filter(r => !!r.promo && effectiveIsOpen(r));
  const favoriteRail = ranked.filter(r => favoriteIds.includes(r.id));
  const again = recentMeals(history, ranked);
  const placement = useSponsoredPlacement('home', {
    catalog: restaurants, setCatalog: setRestaurants, results: ranked, revision: reloadKey, enabled: !nearbyError,
  });

  const openSaved = (s: SavedOrder) => {
    tap();
    if (hasUnresolvableMods(s.items)) {
      router.push(`/restaurant/${s.restaurantId}` as never);
      return;
    }
    void review(s);
  };

  const retryLoad = () => {
    tap();
    setNearbyError(false);
    setNearbyLoading(true);
    setReloadKey((k) => k + 1);
  };

  const removeSaved = (s: SavedOrder) => {
    showAlert(t('savedOrder.removeConfirm'), '', [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('savedOrder.remove'),
        style: 'destructive',
        onPress: () => {
          db.savedOrders.remove(s.id)
            .then(() => setSavedOrders(prev => prev.filter(x => x.id !== s.id)))
            .catch(() => showAlert(t('savedOrder.remove'), t('common.error')));
        },
      },
    ]);
  };

  const tod = period;
  const featuredKey =
    tod === 'evening'
      ? 'home.featuredEvening'
      : tod === 'morning'
        ? 'home.featuredMorning'
        : tod === 'lunch'
          ? 'home.featuredLunch'
          : 'home.featuredLateNight';

  const addrText =
    address?.kind === 'hotel'
      ? `${hotel?.name ?? address.hotelName ?? t('address.hotel')} · ${t('address.room')} ${address.roomNumber ?? '-'}`
      : address?.kind === 'street'
        ? `${address.streetText ?? t('address.title')} ${address.building ?? ''}`.trim()
        : address?.kind === 'beach_pin'
          ? `${address.beachName ?? t('address.beachPin')}`
          : t('address.chooseAddress');

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <ScrollView
        style={{ marginTop: insets.top }}
        onLayout={placement.onViewport}
        onScroll={event => { onTabsScroll?.(event); placement.onScroll(event); }} scrollEventThrottle={32}
        contentContainerStyle={{ paddingBottom: Math.max(120 + insets.bottom, clearance) }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        <View style={[styles.top, { paddingTop: 12 }]}>
          <View style={[styles.addrRow, dir.row]}>
            <Pressable
              onPress={() => {
                tap();
                router.push('/address/picker');
              }}
              accessibilityRole="button"
              accessibilityLabel={`${t('home.deliverTo')}: ${addrText}`}
              style={[styles.addrLeft, dir.row]}>
              <View style={styles.addrIco}>
                <Icon name="location" size={18} color={colors.sea} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.addrLbl, dir.text]}>{t('home.deliverTo')}</Text>
                <View style={[styles.addrNameRow, dir.row]}>
                  <Text style={[styles.addrName, dir.text]} numberOfLines={fontScale > 1.15 ? 2 : 1}>
                    {addrText}
                  </Text>
                  <Icon name="chevronDown" size={14} color={colors.ink3} />
                </View>
              </View>
            </Pressable>
            <CoastalWordmark compact />
          </View>

          {hydrated && !address && (
            <Pressable testID="home-location" accessibilityRole="button"
              style={[styles.locationRow, dir.row]}
              onPress={() => { tap(); startLocatedAddress('street'); }}>
              <Text style={[styles.locationText, dir.text, { flex: 1 }]} accessibilityLiveRegion="polite">
                {origin
                  ? zone ? t('address.nearArea', { area: t('zone.' + zone) }) : t('address.located')
                  : t('address.locateMe')}
                {!origin && !optedIn && <Text style={styles.locationHint}>{'\n'}{t('address.locationUse')}</Text>}
              </Text>
              {origin && <Text style={[styles.locationText, dir.text, { fontWeight: font.weights.bold }]}>
                {t('address.setPin')}
              </Text>}
              <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} color={colors.sea} size={15} />
            </Pressable>
          )}
          <View style={[styles.searchRow, dir.row]}>
            <Pressable
              onPress={() => router.push({ pathname: '/(tabs)/browse', params: { focus: '1' } })}
              accessibilityRole="search"
              accessibilityLabel={t('home.searchHint')}
              style={[styles.search, dir.row]}>
              <Icon name="search" size={16} color={colors.ink3} />
              <Text style={[styles.searchText, dir.text]}>{t('home.searchHint')}</Text>
            </Pressable>
            {inbox.enabled && (
              <Pressable testID="home-inbox" style={styles.bell} accessibilityRole="button"
                accessibilityLabel={inbox.count ? t('inbox.title') + ', ' + t('profile.unread', { count: inbox.count }) : t('inbox.title')}
                onPress={() => { tap(); router.push('/inbox'); }}>
                <Icon name="bell" size={22} color={colors.ink} />
                {inbox.count > 0 && <View style={[styles.badge, dir.isRtl ? { left: -4 } : { right: -4 }]}>
                  <Text style={styles.badgeText}>{formatLocalizedNumber(Math.min(inbox.count, 99), locale)}{inbox.count > 99 ? '+' : ''}</Text>
                </View>}
              </Pressable>
            )}
          </View>
        </View>


        <ActiveOrderBanner inline />
        <ServiceShelf revision={reloadKey} catalogues={catalogues.rows}
          foodAvailable={nearbyLoading || nearbyError ? undefined : restaurants.some(r => effectiveIsOpen(r) && r.acceptsCash !== false)} />
        <HomeStoreCatalogues {...catalogues} />
        <CuisineShortcuts value="all" period={period} onSelect={key => {
          router.push({ pathname: '/(tabs)/browse', params: { category: key, q: '' } });
        }} />
        {placement.sponsor && (
          <View key={placement.sponsor.id} testID="home-sponsored" onLayout={placement.onCard}
            style={{ marginHorizontal: 20, marginTop: 8 }}>
            <RestaurantCard sponsored restaurant={placement.sponsor.restaurant} onOpen={placement.onOpen} />
          </View>
        )}
        {again.length > 0 && (
          <View style={styles.again}>
            <Text accessibilityRole="header" style={[styles.secTitle, dir.text]}>{t('home.reorder')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}
              style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}>
              {again.map(order => (
                <Pressable key={order.id} accessibilityRole="button" disabled={reordering !== null}
                  onPress={() => { tap(); void review(order); }} style={[styles.repeat, dir.row]}>
                  <Icon name="history" size={22} color={colors.sea} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.reorderName, dir.text]}>{order.restaurantName}</Text>
                    <Text numberOfLines={1} style={[styles.reorderSub, dir.text]}>
                      {reordering === order.id ? t('orders.reorderChecking') : order.items.map(item => item.name).join(' · ')}
                    </Text>
                  </View>
                  <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={16} color={colors.sea} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}

        {(!placement.sponsor || placement.regular.length > 0) && <View style={{ paddingHorizontal: 20, marginTop: 14 }}>
          <View style={[styles.secHead, dir.row]}>
            <Text style={[styles.secTitle, dir.text]}>{t('journey.explore')}</Text>
            <Pressable
              onPress={() => {
                tap();
                router.push('/(tabs)/browse');
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('home.seeAll')}>
              <IconLabel icon={dir.isRtl ? 'chevronBack' : 'chevronForward'} style={styles.secMore} size={14}>{t('home.seeAll')}</IconLabel>
            </Pressable>
          </View>
          <View style={{ gap: 9, marginTop: 10 }}>
            {nearbyLoading && restaurants.length === 0 ? (
              [0, 1, 2].map((i) => <SkeletonRestaurantCard key={i} />)
            ) : nearbyError && restaurants.length === 0 ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{t('common.error')}</Text>
                <Pressable
                  onPress={retryLoad}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.retry')}
                  style={styles.retryBtn}>
                  <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
                </Pressable>
              </View>
            ) : restaurants.length === 0 ? (
              <EmptyState
                title={t('empty.generic.title')}
                body={t('home.emptyBody')}
              />
            ) : (
              placement.regular.slice(0, 3).map((r) => <RestaurantCard key={r.id} restaurant={r} />)
            )}
          </View>
        </View>}
        <BeachCover />
        <MoodShelf />
        {savedOrders.length > 0 && (
          <View style={{ paddingHorizontal: 20, marginTop: 14 }}>
            <View style={[styles.secHead, dir.row]}>
              <Text style={styles.secTitle}>{t('home.savedForYou')}</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingTop: 10 }}
              style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}>
              {savedOrders.map((s) =>
                // A preset whose merchant is no longer visible arrives REDACTED
                // (mig 163): empty name, empty items. Rendering it as an
                // ordinary card would show a blank preset claiming "0 items".
                // Say plainly that it is unavailable, and keep it removable —
                // it still occupies one of the five slots until deleted.
                s.isAvailable ? (
                  <Pressable
                    key={s.id}
                    onPress={() => openSaved(s)}
                    disabled={reordering !== null}
                    testID={`saved-reorder-${s.id}`}
                    onLongPress={() => removeSaved(s)}
                    accessibilityRole="button"
                    accessibilityLabel={s.name}
                    style={styles.savedCard}>
                    <IconLabel icon="saved" size={17} style={styles.savedName} numberOfLines={1}>{s.name}</IconLabel>
                    <Text style={styles.savedSub} numberOfLines={1}>{s.restaurantName}</Text>
                    <Text style={styles.savedMeta}>
                      {t('orders.itemsCount', { n: formatNumber(s.items.reduce((n, item) => n + item.quantity, 0), locale) })}
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    key={s.id}
                    // No onPress: there is nothing to open. Long-press still
                    // removes it, matching the available card's gesture.
                    onLongPress={() => removeSaved(s)}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('savedOrder.unavailable')}. ${t('savedOrder.remove')}`}
                    style={[styles.savedCard, { opacity: 0.55 }]}>
                    <IconLabel icon="trash" size={16} style={styles.savedName} numberOfLines={1}>{t('savedOrder.unavailable')}</IconLabel>
                    <Text style={styles.savedSub} numberOfLines={2}>
                      {t('savedOrder.unavailableHint')}
                    </Text>
                  </Pressable>
                ),
              )}
            </ScrollView>
          </View>
        )}

        {favoriteRail.length > 0 && (
          <View style={{ paddingHorizontal: 20, marginTop: 14 }}>
            <View style={[styles.secHead, dir.row]}>
              <Text style={styles.secTitle}>{t('home.favorites')}</Text>
            </View>
            <FlatList
              horizontal
              style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}
              data={favoriteRail}
              keyExtractor={(r) => r.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingTop: 10, paddingEnd: 20 }}
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => {
                    tap();
                    router.push(`/restaurant/${item.id}` as never);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={[item.name, t(restaurantStatus(item))].join(', ')}
                  style={styles.reorderChip}>
                  <RestaurantThumbnail restaurant={item} size={56} />
                  <View style={{ flex: 1 }}>
                    <View style={[styles.metricIcons, dir.row]}>
                      <Icon name="favorite" active size={14} color={styles.reorderName.color} />
                      <Text style={[styles.reorderName, dir.text]} numberOfLines={1}>{item.name}</Text>
                    </View>
                    <View style={[styles.metricIcons, dir.row]}>
                      {effectiveIsOpen(item) ? <>
                        {item.ratingCount > 0 && <Icon name="star" size={12} color={styles.reorderSub.color} />}
                        <Text style={[styles.reorderSub, dir.text]} numberOfLines={1}>
                          {item.ratingCount > 0 && formatNumber(item.rating, locale) + ' · '}{formatPrepTime(item.prepTimeLow, item.prepTimeHigh, locale)}
                        </Text>
                      </> : <Text style={[styles.reorderSub, dir.text]}>{t(restaurantStatus(item))}</Text>}
                    </View>
                  </View>
                </Pressable>
              )}
            />
          </View>
        )}

        {offers.length > 0 && (
          <View style={{ paddingHorizontal: 20, marginTop: 14 }}>
            <View style={[styles.secHead, dir.row]}>
              <Text style={styles.secTitle}>{t('home.offers')}</Text>
            </View>
            <FlatList
              horizontal
              style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}
              data={offers}
              keyExtractor={(r) => r.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingTop: 10, paddingEnd: 20 }}
              renderItem={({ item }) => {
                const promotion = restaurantPromotionLabel(item.promo, locale);
                return (
                  <Pressable
                    onPress={() => {
                      tap();
                      track('offer_tapped', { restaurantId: item.id });
                      router.push(`/restaurant/${item.id}` as never);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name}: ${promotion}`}
                    style={styles.offerChip}>
                    <RestaurantThumbnail restaurant={item} size={56} />
                    <View style={{ flex: 1 }}>
                      <View style={[styles.metricIcons, dir.row]}>
                        <Icon name="promo" size={14} color={styles.offerPromo.color} />
                        <Text style={[styles.offerPromo, dir.text]} numberOfLines={1}>{promotion}</Text>
                      </View>
                      <Text style={styles.reorderName} numberOfLines={1}>{item.name}</Text>
                      <View style={[styles.metricIcons, dir.row]}>
                        {item.ratingCount > 0 && <Icon name="star" size={12} color={styles.reorderSub.color} />}
                        <Text style={[styles.reorderSub, dir.text]} numberOfLines={1}>
                          {item.ratingCount > 0 && formatNumber(item.rating, locale) + ' · '}{formatPrepTime(item.prepTimeLow, item.prepTimeHigh, locale)}
                        </Text>
                      </View>
                    </View>
                  </Pressable>
                );
              }}
            />
          </View>
        )}

        {featured.length > 0 && (
          <View style={{ paddingHorizontal: 20, marginTop: 14 }}>
            <View style={[styles.secHead, dir.row]}>
              <Text style={styles.secTitle} numberOfLines={1}>{t(featuredKey)}</Text>
              <Pressable
                onPress={() => {
                  tap();
                  router.push('/(tabs)/browse');
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('home.seeAll')}>
                <IconLabel icon={dir.isRtl ? 'chevronBack' : 'chevronForward'} style={styles.secMore} size={14}>{t('home.seeAll')}</IconLabel>
              </Pressable>
            </View>
            <FlatList
              horizontal
              style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }}
              data={featured}
              keyExtractor={(r) => r.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 12, paddingEnd: 20 }}
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => {
                    tap();
                    track('featured_tapped', { restaurantId: item.id });
                    router.push(`/restaurant/${item.id}` as never);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={[item.name, t(restaurantStatus(item))].join(', ')}
                  style={styles.feat}>
                  <View style={styles.featLogo}><RestaurantThumbnail restaurant={item} size={66} /></View>
                  <View style={styles.featMeta}>
                    {!isIndependentPurchase(item.id) && (
                      <IconLabel icon="star" size={12} style={styles.featEyebrow}>{t('home.featuredEyebrowLocal')}</IconLabel>
                    )}
                    <Text style={styles.featName}>{item.name}</Text>
                    <View style={[styles.featureMeta, dir.row]}>
                      <Text style={[styles.featSub, dir.text]}>{restaurantCuisineLabel(item, locale)} · {formatPrepTime(item.prepTimeLow, item.prepTimeHigh, locale)}</Text>
                      {item.ratingCount > 0 && <IconLabel icon="star" size={13} style={styles.featSub}>{formatNumber(item.rating, locale)}</IconLabel>}
                    </View>
                  </View>
                </Pressable>
              )}
            />
          </View>
        )}

      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  top: {
    paddingHorizontal: 20,
    paddingBottom: 6,
  },
  again: { gap: 8, marginTop: 10, paddingHorizontal: 20 },
  repeat: { padding: 12, width: 252, gap: 10, alignItems: 'center', borderRadius: 16, backgroundColor: colors.seaSoft },
  addrRow: { minHeight: 46, gap: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  addrLeft: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  addrIco: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addrLbl: {
    fontSize: font.sizes.xs,
    color: colors.ink2,
    fontWeight: font.weights.bold,
    letterSpacing: 0.7,
  },
  addrNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  addrName: { fontSize: font.sizes.xl, color: colors.ink, fontWeight: font.weights.semibold, flexShrink: 1 },
  locationRow: {
    minHeight: 44, marginTop: 6, paddingHorizontal: 12, paddingVertical: 8, gap: 10,
    borderRadius: radius.lg, backgroundColor: colors.seaSoft, alignItems: 'center', justifyContent: 'space-between',
  },
  locationHint: { fontSize: font.sizes.sm, fontWeight: font.weights.medium, color: colors.ink2 },
  locationText: { flexShrink: 1, fontSize: font.sizes.base, fontWeight: font.weights.semibold, color: colors.sea },
  searchRow: { marginTop: 8, gap: 8, alignItems: 'center' },
  bell: {
    width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, ...shadow.soft,
  },
  badge: {
    position: 'absolute', top: -4, minWidth: 18, paddingHorizontal: 4, paddingVertical: 2,
    borderRadius: 12, backgroundColor: colors.accent, alignItems: 'center',
  },
  badgeText: { color: colors.onAccent, fontSize: font.sizes.xs, fontWeight: font.weights.bold },
  search: {
    flex: 1, minHeight: 48,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    ...shadow.soft,
  },
  searchText: { flex: 1, color: colors.ink3, fontSize: font.sizes.lg },
  secHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  secTitle: { fontSize: font.sizes['4xl'], fontWeight: font.weights.extrabold, color: colors.ink, letterSpacing: -0.4, flexShrink: 1 },
  secMore: { fontSize: font.sizes.md, color: colors.sea, fontWeight: font.weights.bold },
  feat: { width: 280, minHeight: 182, borderRadius: radius.xl, padding: 14, gap: 10, backgroundColor: colors.sea },
  featLogo: { alignItems: 'flex-start' },
  featMeta: { flexGrow: 1, justifyContent: 'flex-end' },
  featEyebrow: {
    color: colors.onAccent,
    fontSize: font.sizes.xs,
    fontWeight: font.weights.bold,
    letterSpacing: 0.6,
    opacity: 0.9,
  },
  featName: {
    color: colors.onAccent,
    fontSize: font.sizes['5xl'],
    fontWeight: font.weights.extrabold,
    marginTop: 4,
    letterSpacing: -0.4,
  },
  featureMeta: { columnGap: 8, alignItems: 'center', flexWrap: 'wrap' },
  featSub: { color: colors.onAccent, fontSize: font.sizes.md, opacity: 0.9, marginTop: 4 },
  reorderChip: {
    width: 240,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 8,
    ...shadow.soft,
  },
  reorderImg: { width: 52, height: 52, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  metricIcons: { alignItems: 'center', gap: 4 },
  reorderName: { flexShrink: 1, fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  reorderSub: { flexShrink: 1, fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },
  offerChip: {
    width: 260,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.accent,
    padding: 8,
    ...shadow.soft,
  },
  offerPromo: { flexShrink: 1,
    fontSize: font.sizes.sm,
    color: colors.accent,
    fontWeight: font.weights.extrabold,
    marginBottom: 2,
  },
  savedCard: {
    width: 168,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 12,
    ...shadow.soft,
  },
  savedName: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink },
  savedSub: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 4 },
  savedMeta: { fontSize: font.sizes.sm, color: colors.ink3, marginTop: 6 },
  // Inline load-failure state for the nearby list — same error + retry
  // treatment as restaurant/[id].tsx.
  errorBox: { alignItems: 'center', gap: 14, paddingVertical: 28, paddingHorizontal: 16 },
  errorText: { color: colors.ink2, fontSize: font.sizes.lg, textAlign: 'center', lineHeight: 24 },
  retryBtn: {
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.ink,
  },
  retryText: { color: colors.onInk, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
}));
