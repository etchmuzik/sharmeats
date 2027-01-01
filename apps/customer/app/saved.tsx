import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../src/components/Icon';
import { IconLabel } from '../src/components/IconLabel';
import { BackButton } from '../src/components/BackButton';
import { StorefrontList } from '../src/components/StorefrontList';
import { font, radius, shadow } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { db, isBackendLive } from '../src/data';
import { useSession } from '../src/store/session';
import { formatEgp } from '../src/lib/format';
import { tap } from '../src/haptics';
import { syncFavoriteRestaurantsFromServer, useFavoriteItem } from '../src/lib/favorites';
import { useDirection } from '../src/lib/direction';
import { useOrderAlert } from '../src/components/OrderAlert';
import { useReorder } from '../src/hooks/useReorder';
import { PurchaseNotice } from '../src/components/PurchaseNotice';
import { isIndependentPurchase } from '../src/lib/independentPurchase';
import { mealSummary } from '../src/lib/orderExperience';
import type { Restaurant, SavedOrder } from '../src/data/types';
import { readSavedDishes, readSavedPlaces, type SavedDish, type SavedList } from '../src/lib/savedLists';

type Tab = 'items' | 'places' | 'meals';

/**
 * Saved — the customer's kept dishes and restaurants.
 *
 * Unavailable dishes and closed restaurants are shown, greyed out, rather than
 * filtered away: a save that silently vanishes reads as a bug, and "it's back"
 * is the main reason to keep a list like this. Only the ADD action is disabled.
 */
export default function Saved() {
  const hydrated = useSession(s => s.hydrated);
  const version = useSession(s => s.favoriteIdentityVersion);
  const colors = useThemeColors();
  if (!hydrated) return <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator color={colors.accent} /></View>;
  return <SavedLists key={version} />;
}

function SavedLists() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const dir = useDirection();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { tab: initialTab } = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(initialTab === 'meals' || initialTab === 'places' ? initialTab : 'items');
  const favoriteIds = useSession(s => s.favoriteIds);
  const itemIds = useSession(s => s.favoriteItemIds);
  const removals = useSession(s => s.pendingFavoriteItemRemovals);
  const signedIn = useSession(s => s.isSignedIn && !!s.phone && s.phone !== 'guest');
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<SavedList<SavedDish> | null>(null);
  const [places, setPlaces] = useState<SavedList<Restaurant> | null>(null);
  const previous = useRef<{ items: SavedDish[]; places: Restaurant[] }>({ items: [], places: [] });

  useFocusEffect(useCallback(() => {
    let latest = 0;
    let recovery: ReturnType<typeof setTimeout> | undefined;
    function retryLater() {
      if (recovery !== undefined) return;
      recovery = setTimeout(() => {
        recovery = undefined;
        if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') refresh();
      }, 30_000);
    }
    function refresh() {
      clearTimeout(recovery);
      recovery = undefined;
      const request = ++latest;
      const reads = new Map<string, Promise<Restaurant | null>>();
      function venue(id: string) {
        const existing = reads.get(id);
        if (existing) return existing;
        const pending = db.restaurants.get(id);
        reads.set(id, pending);
        return pending;
      }
      async function placesForAccount() {
        if (!signedIn || !isBackendLive) return readSavedPlaces(favoriteIds, previous.current.places, venue);
        const version = useSession.getState().favoriteIdentityVersion;
        const verified = await syncFavoriteRestaurantsFromServer();
        const session = useSession.getState();
        if (request !== latest || session.favoriteIdentityVersion !== version) return null;
        const places = await readSavedPlaces(session.favoriteIds, previous.current.places, venue);
        return verified ? places : { ...places, failed: true };
      }
      void placesForAccount().then(result => {
        if (latest !== request || !result) return;
        previous.current.places = result.rows;
        setPlaces(result);
        if (result.failed) retryLater();
      });
      void readSavedDishes(itemIds, removals, previous.current.items,
        signedIn ? () => db.user.listFavoriteItems() : async () => [], id => db.menus.getItem(id), venue).then(result => {
        if (latest !== request) return;
        previous.current.items = result.rows;
        setItems(result);
        if (result.failed) retryLater();
      });
    }
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    if (typeof window !== 'undefined') window.addEventListener?.('online', refresh);
    return () => {
      ++latest;
      clearTimeout(recovery);
      sub.remove();
      if (typeof window !== 'undefined') window.removeEventListener?.('online', refresh);
    };
  }, [favoriteIds, itemIds, removals, signedIn, revision]));

  const status = tab === 'items' ? items : places;
  const visibleItems = (items?.rows ?? []).filter(row => !removals.includes(row.menuItemId));
  const visiblePlaces = (places?.rows ?? []).filter(row => favoriteIds.includes(row.id));
  const empty = (tab === 'items' ? visibleItems : visiblePlaces).length === 0;
  const retry = () => setRevision(value => value + 1);
  const forgetDish = (id: string) => {
    previous.current.items = previous.current.items.filter(row => row.menuItemId !== id);
    setItems(current => current && { ...current, rows: current.rows.filter(row => row.menuItemId !== id) });
  };

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.head, dir.row, { paddingTop: insets.top + 12 }]}>
        <BackButton />
        <Text style={styles.title}>{t('saved.title')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <View style={[styles.tabs, dir.row]} accessibilityRole="tablist">
        {(['items', 'places', 'meals'] as const).map((key) => {
          const active = tab === key;
          return (
            <Pressable
              key={key}
              onPress={() => {
                tap();
                setTab(key);
              }}
              testID={`saved-tab-${key}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[styles.tab, active && styles.tabActive]}>
              <Text style={[styles.tabText, active && styles.tabTextActive]}>
                {t(key === 'items' ? 'saved.itemsTab' : key === 'places' ? 'saved.placesTab' : 'saved.mealsTab')}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {tab === 'meals' ? <SavedMeals /> : <>
        {status?.failed && <View style={styles.recovery} accessibilityRole="alert" testID="saved-read-error">
          <Text style={styles.emptyHint}>{t(tab === 'items' ? 'saved.itemsReadFailed' : 'saved.placesReadFailed')}</Text>
          <Pressable accessibilityRole="button" onPress={retry} style={styles.retry}>
            <IconLabel icon="refresh" style={styles.itemReason}>{t('common.retry')}</IconLabel>
          </Pressable>
        </View>}
        {!status ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : empty && status.failed ? null : empty && status.missing > 0 ? (
          <View style={styles.center}><Text style={styles.emptyHint}>{t('saved.catalogUnavailable')}</Text>
            <Pressable accessibilityRole="button" onPress={retry} style={styles.retry}><IconLabel icon="refresh" style={styles.itemReason}>{t('common.retry')}</IconLabel></Pressable>
          </View>
        ) : empty ? (
          <View style={styles.center} testID={`saved-empty-${tab}`}>
            <Text style={styles.emptyTitle}>
              {t(tab === 'items' ? 'saved.emptyItems' : 'saved.emptyPlaces')}
            </Text>
            <Text style={styles.emptyHint}>
              {t(tab === 'items' ? 'saved.emptyItemsHint' : 'saved.emptyPlacesHint')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                tap();
                router.push('/(tabs)/browse');
              }}
              style={styles.browseBtn}>
              <IconLabel icon="search" style={styles.browseText}>{t('saved.browse')}</IconLabel>
            </Pressable>
          </View>
        ) : (
          <ScrollView testID={`saved-list-${tab}`} contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 + insets.bottom }}>
            {tab === 'items'
              ? visibleItems.map((item) => <SavedItemRow key={item.menuItemId} item={item} onRemove={forgetDish} />)
              : <StorefrontList restaurants={visiblePlaces} />}
            {status.missing > 0 && <Text style={styles.emptyHint}>{t('saved.catalogUnavailable')}</Text>}
          </ScrollView>
        )}
      </>}
    </View>
  );
}

function SavedMeals() {
  const styles = useStyles();
  const t = useT();
  const dir = useDirection();
  const router = useRouter();
  const locale = useSession(s => s.locale);
  const insets = useSafeAreaInsets();
  const alert = useOrderAlert();
  const { review, checking } = useReorder('saved_preset');
  const [meals, setMeals] = useState<SavedOrder[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useFocusEffect(useCallback(() => {
    let current = true;
    setFailed(false);
    setMeals(null);
    void db.savedOrders.list().then(rows => {
      if (current) setMeals(rows);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [revision]));

  const remove = (meal: SavedOrder) => {
    const identity = useSession.getState().favoriteIdentityVersion;
    alert(t('savedOrder.removeConfirm'), '', [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('savedOrder.remove'), style: 'destructive', onPress: () => {
        if (identity !== useSession.getState().favoriteIdentityVersion) return;
        void db.savedOrders.remove(meal.id).then(() => {
          setMeals(rows => rows?.filter(row => row.id !== meal.id) ?? null);
        }).catch(() => alert(t('common.error')));
      } },
    ]);
  };

  if (failed) return <View style={styles.center}>
    <Text accessibilityRole="alert" style={styles.emptyHint}>{t('common.error')}</Text>
    <Pressable accessibilityRole="button" onPress={() => setRevision(n => n + 1)} style={styles.retry}>
      <IconLabel icon="refresh" style={styles.itemReason}>{t('common.retry')}</IconLabel>
    </Pressable>
  </View>;
  if (!meals) return <View style={styles.center}><ActivityIndicator color={styles.heart.color} /></View>;
  if (!meals.length) return <View style={styles.center} testID="saved-empty-meals">
    <Icon name="mealReady" appearance="artwork" size={60} />
    <Text style={styles.emptyTitle}>{t('saved.emptyMeals')}</Text>
    <Text style={styles.emptyHint}>{t('saved.mealHint')}</Text>
    <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/orders')} style={styles.browseBtn}>
      <IconLabel icon="orderReceipt" style={styles.browseText}>{t('tabs.orders')}</IconLabel>
    </Pressable>
  </View>;
  return <ScrollView testID="saved-list-meals" contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 + insets.bottom }}>
    {meals.map(meal => <View key={meal.id} style={[styles.row, { padding: 16 }]}>
      <Text style={[styles.itemName, dir.text]}>{meal.isAvailable ? meal.name : t('savedOrder.unavailable')}</Text>
      {meal.isAvailable && <>
        <Text style={[styles.itemMeta, dir.text]}>{meal.restaurantName}</Text>
        <PurchaseNotice variant="badge" restaurantId={meal.restaurantId} />
        <Text style={[styles.itemMeta, dir.text]}>{mealSummary(meal.items, locale).names}</Text>
      </>}
      <View style={[dir.row, { flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }]}>
        {meal.isAvailable && <Pressable disabled={checking !== null} accessibilityRole="button"
          testID={`saved-reorder-${meal.id}`} onPress={() => void review(meal)} style={styles.browseBtn}>
          <IconLabel icon="refresh" style={styles.browseText}>
            {checking === meal.id ? t('orders.reorderChecking') : t('orders.reorder')}
          </IconLabel>
        </Pressable>}
        <Pressable accessibilityRole="button" disabled={checking !== null} onPress={() => remove(meal)} style={styles.retry}>
          <IconLabel icon="trash" style={styles.itemMeta}>{t('savedOrder.remove')}</IconLabel>
        </Pressable>
      </View>
    </View>)}
  </ScrollView>;
}

function SavedItemRow({ item, onRemove }: { item: SavedDish; onRemove: (id: string) => void }) {
  const styles = useStyles();
  const router = useRouter();
  const dir = useDirection();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const { remove } = useFavoriteItem(item.menuItemId, item.restaurantId);
  // "Can I order this right now?" is item availability AND the restaurant being
  // open and active. Any of those false means we show it, dimmed, with the
  // reason — never hide it.
  const orderable = item.isAvailable && item.restaurantIsOpen && item.restaurantIsActive;
  const reason = !item.isAvailable
    ? t('saved.unavailable')
    : !item.restaurantIsActive || item.restaurantIsOpen === false
      ? t(isIndependentPurchase(item.restaurantId) ? 'purchase.paused' : 'saved.restaurantClosed')
      : item.restaurantIsOpen === null ? t('restaurant.availabilityUnknown') : null;

  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => {
          tap();
          router.push(`/item/${item.menuItemId}`);
        }}
        testID={`saved-dish-${item.menuItemId}`}
        accessibilityRole="button" accessibilityLabel={[item.name, item.restaurantName, isIndependentPurchase(item.restaurantId) && t('purchase.badge'), formatEgp(item.priceEgp, locale), reason].filter(Boolean).join(', ')}
        style={[styles.rowBody, dir.row, dir.isRtl ? { paddingLeft: 52 } : { paddingRight: 52 }]}>
        {item.image ? (
          <Image source={{ uri: item.image }} style={[styles.thumb, !orderable && styles.thumbDim]} />
        ) : (
          <View style={[styles.thumb, styles.thumbEmpty, !orderable && styles.thumbDim]}>
            <Icon name="dish" size={26} color={styles.itemMeta.color} />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <Text style={[styles.itemName, dir.text]} numberOfLines={2}>
            {item.name}
          </Text>
          <Text style={[styles.itemMeta, dir.text]} numberOfLines={2}>
            {item.restaurantName}
          </Text>
          <PurchaseNotice variant="badge" restaurantId={item.restaurantId} />
          {reason ? <Text style={[styles.itemReason, dir.text]}>{reason}</Text> : null}
        </View>
        <View style={styles.rowRight}>
          <Text style={styles.itemPrice}>{formatEgp(item.priceEgp, locale)}</Text>
        </View>
      </Pressable>
      <Pressable
        onPress={() => {
          tap();
          remove();
          onRemove(item.menuItemId);
        }}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={`${t('saved.removeItem')} · ${item.name}`}
        style={[styles.heartBtn, dir.isRtl ? { left: 2 } : { right: 2 }]}>
        <Icon name="favorite" active size={22} color={styles.heart.color} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: font.sizes['5xl'],
    fontWeight: font.weights.extrabold,
    letterSpacing: -0.4,
    color: colors.ink,
  },
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  tab: {
    flex: 1,
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  tabActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  tabText: { textAlign: 'center', fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.ink2 },
  tabTextActive: { color: colors.onAccent },
  recovery: { paddingHorizontal: 16, paddingVertical: 10, alignItems: 'center', gap: 4 },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  emptyHint: { fontSize: font.sizes.lg, color: colors.ink3, textAlign: 'center' },
  browseBtn: {
    minHeight: 44, justifyContent: 'center',
    marginTop: 12,
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  browseText: { color: colors.onAccent, fontWeight: font.weights.bold, fontSize: font.sizes.lg },
  row: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow.soft,
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
  },
  thumbDim: { opacity: 0.55 },
  thumb: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.line2 },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  itemName: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  itemMeta: { fontSize: font.sizes.md, color: colors.ink3, marginTop: 2 },
  itemReason: { fontSize: font.sizes.md, color: colors.accent, marginTop: 4, fontWeight: font.weights.bold },
  rowRight: { alignItems: 'flex-end', gap: 8 },
  itemPrice: { fontSize: font.sizes.lg, fontWeight: font.weights.extrabold, color: colors.ink },
  heartBtn: { position: 'absolute', top: 4, width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  heart: { color: colors.accent },
}));
