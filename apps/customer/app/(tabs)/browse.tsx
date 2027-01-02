import { readWithDeadline } from '../../src/lib/readWithDeadline';
import { useDiscoveryLocation } from '../../src/hooks/DiscoveryLocation';
import { useSponsoredPlacement } from '../../src/hooks/useSponsoredPlacement';
import { browseChips, browseEmptyState, discover } from '../../src/lib/discovery';
import { MenuPhoto } from '../../src/components/MenuPhoto';
import { dishTerms } from '../../src/lib/catalogSearch';
import { restaurantMatchesQuery } from '../../src/lib/catalogLanguage';
import { IconLabel } from '../../src/components/IconLabel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radius } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { HomeStoreCatalogues, useStoreCatalogues } from '../../src/components/StoreCatalogues';
import { StoreBrand } from '../../src/components/StoreBrand';
import { packLabel } from '../../src/components/retailCatalogue';
import { moreProducts, storeSearchPlan } from '../../src/components/storeSearch';
import { useStoreProductSearch } from '../../src/components/useStoreProductSearch';
import { storeLinks } from '../../src/components/storeDirectory';
import { BrowseSearch } from '../../src/components/BrowseSearch';
import { useTabsClearance, useTabsScroll } from '../../src/navigation/TabsScroll';
import { parseMealBudget } from '../../src/lib/mealBudget';
import { findPricedMeals } from '../../src/lib/findPricedMeals';
import { CuisinePill } from '../../src/components/CuisinePill';
import { BROWSE_CUISINES } from '../../src/components/CuisineArtwork';
import { CuisineChip } from '../../src/components/CuisineChip';
import { RestaurantCard } from '../../src/components/RestaurantCard';
import { Icon, type IconName } from '../../src/components/Icon';
import { db } from '../../src/data';
import type { Cuisine, ItemFlag, MenuItem, Restaurant } from '../../src/data/types';
import { formatLocalizedNumber, useT } from '../../src/i18n';
import { useDirection } from '../../src/lib/direction';
import { formatEgp } from '../../src/lib/format';
import { effectiveIsOpen } from '../../src/lib/openHours';
import { tap } from '../../src/haptics';
import { track } from '../../src/lib/analytics';
import { useSession } from '../../src/store/session';

/**
 * Debounce a changing value so effects fire after typing settles, not on every
 * keystroke. Used to throttle the search_performed analytics event.
 */
function useDebounce<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState<T>(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

/**
 * A dish result plus the merchant it belongs to. `search_catalog` (Package 07,
 * migration 188) returns ids and ranking; the rows are hydrated here against the
 * restaurant list already in memory, so no extra round trip per result.
 */
interface MenuMatch {
  item: MenuItem;
  restaurant: Restaurant;
}

// Halal is the default in Egypt — no filter needed. Keep vegetarian + GF only.
const FLAG_FILTERS = [
  { key: 'vegetarian', icon: 'leaf' },
  { key: 'glutenfree', icon: 'glutenFree' },
] as const;

type SortKey = 'recommended' | 'rating' | 'fee' | 'fastest';

// Recommended uses proximity when a destination is available.
const SORTS: { key: SortKey; tKey: string; icon: IconName }[] = [
  { key: 'recommended', tKey: 'browse.sortRecommended', icon: 'recommend' },
  { key: 'rating', tKey: 'browse.sortRating', icon: 'rating' },
  { key: 'fee', tKey: 'browse.sortFee', icon: 'scooter' },
  { key: 'fastest', tKey: 'browse.sortFastest', icon: 'clock' },
];

export default function BrowseTab() {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const t = useT();
  const dir = useDirection();
  const [cuisine, setCuisine] = useState<Cuisine | 'all'>('all');
  const { q, category, focus } = useLocalSearchParams<{q?: string; category?: string; focus?: string}>();
  useEffect(() => {
    const filter = BROWSE_CUISINES.find(choice => choice === category);
    if (filter) setCuisine(filter);
  }, [category]);
  const [query, setQuery] = useState(typeof q === 'string' ? q : '');
  const searchInput = useRef<TextInput>(null);
  useEffect(() => {
    if (focus !== '1') return;
    const frame = requestAnimationFrame(() => {
      searchInput.current?.focus();
      router.setParams({ focus: '' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, router]);
  const [searchFocused, setSearchFocused] = useState(false);
  const railDirection = dir.isRtl ? 'rtl' : 'ltr';
  const onTabsScroll = useTabsScroll(searchFocused);
  const clearance = useTabsClearance();
  useEffect(() => { if (typeof q === 'string') setQuery(q); }, [q]);
  const [all, setAll] = useState<Restaurant[]>([]);
  const [menuResult, setMenuResult] = useState({query: '', rows: [] as MenuMatch[], more: false});
  const [limit, setLimit] = useState(12);
  const [lookupPending, setLookupPending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activeFlags, setActiveFlags] = useState<Set<'vegetarian' | 'glutenfree'>>(new Set());
  const [sort, setSort] = useState<SortKey>('recommended');
  const [openNow, setOpenNow] = useState(false);
  // Restaurant ids satisfying EVERY active dietary filter, resolved server-side.
  // Keyed by the filter set that produced them, so a stale response for a filter
  // the user has already changed cannot be mistaken for the current answer.
  const [flagResult, setFlagResult] = useState<{
    key: string;
    restaurantIds: Set<string>;
  } | null>(null);
  const [dietaryFilterFailed, setDietaryFilterFailed] = useState(false);
  const [menuSearchFailed, setMenuSearchFailed] = useState(false);
  // Bumped by pull-to-refresh and by the retry buttons, so a failed catalog call
  // can be re-run without remounting the screen.
  const [catalogRefreshGeneration, setCatalogRefreshGeneration] = useState(0);

  const recentSearches = useSession((s) => s.recentSearches);
  const rememberSearch = useSession((s) => s.rememberSearch);
  const forgetSearch = useSession((s) => s.forgetSearch);
  const clearRecentSearches = useSession((s) => s.clearRecentSearches);
  const locale = useSession((s) => s.locale);

  // Sorted+joined so the effect re-runs when the flag SET CHANGES, not merely
  // when its size does: swapping vegetarian for gluten-free keeps size at 1, and
  // keying on `.size` left the previous filter's ids in place.
  const activeFlagKey = [...activeFlags].sort().join('|');

  useEffect(() => {
    if (activeFlagKey === '') {
      setFlagResult(null);
      setDietaryFilterFailed(false);
      return;
    }

    let cancelled = false;
    setFlagResult(null);
    setDietaryFilterFailed(false);
    (async () => {
      try {
        const selectedFlags = activeFlagKey.split('|') as ItemFlag[];
        const ids = await readWithDeadline(() => db.menus.restaurantIdsForFlags(selectedFlags));
        if (!cancelled) setFlagResult({ key: activeFlagKey, restaurantIds: ids });
      } catch {
        // A failed index must not strand the list: match nothing and say so,
        // rather than silently showing restaurants that may not qualify.
        if (!cancelled) {
          setFlagResult({ key: activeFlagKey, restaurantIds: new Set() });
          setDietaryFilterFailed(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeFlagKey, catalogRefreshGeneration]);

  // Only a successful catalog response can confirm there are no matches.
  // Keep the last successful results, query and filter selections on failure.
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const catalogRequestPending = useRef(false);

  const load = useCallback(async (manual: boolean) => {
    if (catalogRequestPending.current) return;
    catalogRequestPending.current = true;
    if (manual) setRefreshing(true);
    try {
      const r = await readWithDeadline(() => db.restaurants.list());
      setAll(r);
      setCatalogStatus('ready');
    } catch {
      setCatalogStatus('error');
    } finally {
      if (manual) {
        setCatalogRefreshGeneration((generation) => generation + 1);
        setRefreshing(false);
      }
      catalogRequestPending.current = false;
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const onRefresh = useCallback(() => {
    void load(true);
  }, [load]);

  // One debounced value drives BOTH the query and the analytics event.
  //
  // The search effect used to key on the raw `query`, so it fired on every
  // keystroke while only the analytics call was debounced. Combined with a
  // per-restaurant fetch loop that cost four round trips each, a single typed
  // word issued hundreds of requests, most of them for prefixes the user had
  // already moved past.
  const debouncedQuery = useDebounce(query, 350);
  useEffect(() => { setLimit(12); }, [query, activeFlagKey, cuisine, openNow]);

  // Cross-restaurant dish search goes through Package 07's visibility-scoped,
  // bounded RPC, then hydrates only the returned rows against the restaurant
  // list already loaded — so a result set costs one round trip, not one per
  // merchant.
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (q.length < 2 || all.length === 0) {
      setMenuResult({query:q, rows:[], more:false});
      setLookupPending(false);
      setMenuSearchFailed(false);
      return;
    }
    let cancelled = false;
    setLookupPending(true);
    setMenuSearchFailed(false);
    (async () => {
      try {
        const restaurantsById = new Map(all.map((restaurant) => [restaurant.id, restaurant]));
        const budget = parseMealBudget(q);
        const eligible = all.filter(r => (!openNow || effectiveIsOpen(r)) && (cuisine === 'all' || r.cuisines.includes(cuisine)));
        const filter = {
          flags: [...activeFlags], restaurantIds: new Set(eligible.map(r => r.id)),
          cancelled: () => cancelled,
        };
        const results = await readWithDeadline(async () => budget
          ? [await findPricedMeals(budget, filter, limit + 1)]
          : Promise.all(dishTerms(q).map(term => db.menus.search(term, limit + 1, filter))));
        const items = [...new Map(results.flat().map(item => [item.id, item])).values()];
        const matches = items.flatMap((item): MenuMatch[] => {
          const restaurant = restaurantsById.get(item.restaurantId);
          return restaurant ? [{ item, restaurant }] : [];
        });
        // A slower earlier request must not overwrite a newer result.
        if (!cancelled) setMenuResult({ query:q, rows:matches.slice(0, limit), more: matches.length > limit });
      } catch {
        if (!cancelled) {
          setMenuResult({query:q, rows:[], more:false});
          setMenuSearchFailed(true);
        }
      } finally {
        if (!cancelled) setLookupPending(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [all, debouncedQuery, catalogRefreshGeneration, activeFlags, openNow, cuisine, limit]);

  // Analytics: one event per settled search rather than one per keystroke. We log
  // only the query length — never the raw text — to avoid capturing PII.
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (q.length < 2) return;
    track('search_performed', { queryLength: q.length });
  }, [debouncedQuery]);

  const { origin, approximate, zone } = useDiscoveryLocation();
  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    const searchTerms = dishTerms(q);
    const catalog = origin || zone ? discover(all, zone, origin, approximate) : all;
    const result = catalog.filter((r) => {
      if (openNow && !effectiveIsOpen(r)) return false;
      if (cuisine !== 'all' && !r.cuisines.includes(cuisine as Cuisine)) return false;
      // flagResult is null until the index resolves, and is keyed by the filter
      // set that produced it — so a result for a filter the user has already
      // changed never leaks through. Both cases correctly show "no results" for
      // a moment rather than briefly showing restaurants that may not qualify.
      if (activeFlags.size > 0) {
        if (flagResult?.key !== activeFlagKey || !flagResult.restaurantIds.has(r.id)) {
          return false;
        }
      }
      if (!q) return true;
      return searchTerms.some(term => restaurantMatchesQuery(r, term, locale));
    });
    // filter() already copied, so in-place sort is safe. Catalog is small
    // (curated ~20 merchants) — client-side sorting is fine.
    if (sort !== 'recommended') result.sort((a, b) => {
      // Guides have no comparable rating, fee or prep time. Keep them in catalog order after venues.
      if (a.menuOnly || b.menuOnly) return Number(!!a.menuOnly) - Number(!!b.menuOnly);
      if (sort === 'rating') return b.rating - a.rating;
      if (sort === 'fee') return a.deliveryFeeEgp - b.deliveryFeeEgp;
      return a.prepTimeLow - b.prepTimeLow;
    });
    return result;
  }, [all, cuisine, query, activeFlags, activeFlagKey, flagResult, openNow, sort, locale, origin, approximate, zone]);

  const trimmedQuery = query.trim();

  // While the debounce is still catching up, the results on screen belong to a
  // query the user has already changed. Showing them would caption the new query
  // with the old query's dishes.
  const displayedMenuMatches = trimmedQuery === menuResult.query ? menuResult.rows.filter(({item,restaurant}) =>
    (!openNow || effectiveIsOpen(restaurant)) &&
    (cuisine === 'all' || restaurant.cuisines.includes(cuisine)) &&
    [...activeFlags].every(flag => item.flags.includes(flag))) : [];
  const searchingDishes = trimmedQuery.length >= 2 && all.length > 0 &&
    (trimmedQuery !== debouncedQuery.trim() || trimmedQuery !== menuResult.query || lookupPending);
  const waitingForFlags = activeFlags.size > 0 && flagResult?.key !== activeFlagKey && !dietaryFilterFailed;
  const visibleMenuSearchFailed = trimmedQuery === debouncedQuery.trim() && menuSearchFailed;

  // How many filters are narrowing the list. This drives the empty state:
  // "nothing matches what you typed" and "your filters excluded everything" are
  // different problems, and only the second one has a fix the user can act on.
  // Sort is excluded — it reorders, it never removes.
  const activeFilterCount = (openNow ? 1 : 0) + activeFlags.size + (cuisine !== 'all' ? 1 : 0);
  const catalogues = useStoreCatalogues(catalogRefreshGeneration, true);
  const stores = activeFilterCount ? [] : storeLinks(catalogues.rows, t, trimmedQuery);
  const [productRequest, setProductRequest] = useState('');
  const [productLimit, setProductLimit] = useState(6);
  useEffect(() => { setProductRequest(''); setProductLimit(6); }, [trimmedQuery]);
  const plan = storeSearchPlan({
    query: trimmedQuery, focused: searchFocused, filters: activeFilterCount, matches: stores.length,
    pending: catalogues.pending, failed: catalogues.failed, published: catalogues.rows.length > 0,
    restaurantsReady: catalogStatus === 'ready' && trimmedQuery === debouncedQuery.trim()
      && !searchingDishes && !visibleMenuSearchFailed,
    hasFood: filtered.length > 0 || displayedMenuMatches.length > 0,
    requested: productRequest === trimmedQuery,
  });
  const products = useStoreProductSearch(catalogues.rows, trimmedQuery, plan.searchProducts);
  const emptyState = browseEmptyState(all.length, activeFilterCount, trimmedQuery);

  const clearFilters = useCallback(() => {
    tap();
    setOpenNow(false);
    setActiveFlags(new Set());
    setCuisine('all');
  }, []);

  /**
   * Record a query the user COMMITTED to — submitted from the keyboard, or
   * followed through to a dish or a restaurant.
   *
   * Deliberately NOT the debounced query. Recording what people type would fill
   * an eight-slot list with "piz" and "pizz" and evict the searches actually
   * worth keeping; committing is the only signal that a query meant something.
   */
  const commitSearch = useCallback(
    (q: string) => {
      rememberSearch(q);
    },
    [rememberSearch],
  );

  /** Replay a saved search. Re-recording it promotes it back to the top. */
  const runRecentSearch = useCallback(
    (q: string) => {
      tap();
      setQuery(q);
      rememberSearch(q);
      // Length only, never the text — see the analytics deny-list.
      track('search_recent_used', { queryLength: q.length });
    },
    [rememberSearch],
  );

  // Shown whenever the box is empty rather than while it is focused. Gating on
  // focus would race the blur that fires when a row is tapped: the panel would
  // unmount before the press landed.
  const showRecents = trimmedQuery.length === 0 && recentSearches.length > 0 && (searchFocused || !activeFilterCount);
  const isSearching = trimmedQuery.length > 0 || activeFilterCount > 0;
  // A customer-chosen sort always wins. Paid discovery uses the same
  // restaurant results as all the other cards, including dietary filters.
  const placement = useSponsoredPlacement('browse', {
    catalog: all, setCatalog: setAll, results: filtered, revision: catalogRefreshGeneration,
    enabled: catalogStatus === 'ready' && sort === 'recommended',
  });

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.top, { paddingTop: insets.top + 14 }]}>
        <BrowseSearch inputRef={searchInput} focused={searchFocused} onFocusChange={setSearchFocused}
          value={query} onChange={setQuery} onSubmit={commitSearch}>
          {!trimmedQuery && !activeFilterCount && (
            <View style={[dir.row, { gap: 8, flexWrap: 'wrap' }]}>
              {['journey.budget', 'coast.budgetQuery'].map(key => (
                <Pressable key={key} style={[styles.budgetPrompt, dir.row]} accessibilityRole="button"
                  onPress={() => setQuery(t(key))}>
                  <Icon name="search" size={14} color={colors.sea} />
                  <Text style={styles.budgetText}>{t(key)}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </BrowseSearch>
        {/* Set the scroll origin as well as the order so Arabic starts with All. */}
        <ScrollView
          key={railDirection + '-' + (category || 'all')}
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          style={{ direction: railDirection }}
          contentContainerStyle={styles.cuisineRow}>
          {browseChips(BROWSE_CUISINES, category).map((c) => (
            <CuisineChip
              key={c}
              label={t('cuisine.' + c)}
              cuisine={c}
              active={cuisine === c}
              onPress={() => setCuisine(c)}
            />
          ))}
        </ScrollView>
        <ScrollView
          key={'flags-' + railDirection}
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          style={{ direction: railDirection }}
          contentContainerStyle={styles.flagRow}>
          <CuisinePill
            label={t('browse.openNow')}
            icon="openStore"
            active={openNow}
            onPress={() => setOpenNow((v) => !v)}
          />
          {FLAG_FILTERS.map((f) => (
            <CuisinePill
              key={f.key}
              label={t('flag.' + f.key)}
              icon={f.icon}
              active={activeFlags.has(f.key)}
              onPress={() => {
                setActiveFlags((prev) => {
                  const next = new Set(prev);
                  if (next.has(f.key)) next.delete(f.key);
                  else next.add(f.key);
                  return next;
                });
              }}
            />
          ))}
          <View style={styles.sortDivider} />
          {SORTS.map((s) => (
            <CuisinePill
              key={s.key}
              label={t(s.tKey)}
              icon={s.icon}
              active={sort === s.key}
              onPress={() => setSort(s.key)}
            />
          ))}
        </ScrollView>
      </View>

      <FlatList
        onLayout={placement.onViewport}
        onScroll={event => { onTabsScroll?.(event); placement.onScroll(event); }}
        scrollEventThrottle={32}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        data={placement.regular}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Math.max(120 + insets.bottom, clearance), gap: 12 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          // Keep the header at scroll origin so card layout includes the top inset.
          <View style={{ paddingTop: 16 }}>
            {(plan.directory || products.failed) && (
              <HomeStoreCatalogues {...catalogues} failed={catalogues.failed || products.failed} matches={stores} />
            )}
            {plan.offerProducts && (
              <Pressable testID="browse-product-search" accessibilityRole="button"
                style={[styles.budgetPrompt, dir.row]} onPress={() => setProductRequest(trimmedQuery)}>
                <Icon name="search" size={16} color={colors.sea} />
                <Text style={[styles.budgetText, dir.text]}>{t('retail.search')}</Text>
              </Pressable>
            )}
            {products.pending && (
              <Text accessibilityLiveRegion="polite" style={[styles.menuSub, dir.text]}>{t('common.loading')}</Text>
            )}
            {plan.searchProducts && !products.pending && !products.failed && !products.matches.length && productRequest === trimmedQuery && (
              <Text accessibilityLiveRegion="polite" style={[styles.menuSub, dir.text]}>{t('retail.noResults')}</Text>
            )}
            {products.matches.length > 0 && (
              <View style={styles.menuMatchWrap}>
                <Text accessibilityRole="header" style={[styles.sectionTitle, dir.text]}>
                  {t('retail.products', { count: formatLocalizedNumber(products.matches.length, locale) })}
                </Text>
                {products.matches.slice(0, productLimit).map(product => (
                  <Pressable key={product.sku} testID={'browse-product-' + product.sku} accessibilityRole="button"
                    onPress={() => {
                      tap();
                      commitSearch(trimmedQuery);
                      router.push({ pathname: '/catalogue/[store]', params: { store: product.store, sku: product.sku } });
                    }}
                    style={({ pressed }) => [styles.menuRow, dir.row, pressed && { opacity: 0.85 }]}>
                    <StoreBrand store={product.store} size={44} />
                    <View style={{ flex: 1 }}>
                      <Text {...dir.nameProps} style={[styles.menuName, dir.nameText]}>{product.name}</Text>
                      <Text style={[styles.menuSub, dir.text]}>
                        {t('retail.' + product.store + 'Name')} · {packLabel(product.unit, locale)}
                        {catalogues.delivery && ' · ' + t(catalogues.delivery.includes(product.store) ? 'store.checkAvailability' : 'restaurant.closed')}
                      </Text>
                    </View>
                    <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={16} color={colors.sea} />
                  </Pressable>
                ))}
                {products.matches.length > productLimit && (
                  <Pressable accessibilityRole="button" onPress={() => setProductLimit(n => n + 12)} style={styles.retryButton}>
                    <Text style={styles.retryText}>{moreProducts[locale]}</Text>
                  </Pressable>
                )}
              </View>
            )}
            {catalogStatus === 'error' && (
              <View testID="browse-catalog-error" accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.catalogError}>
                <Text style={[styles.catalogErrorText, dir.text]}>{t('common.error')}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('common.retry')}
                  accessibilityState={{ disabled: refreshing, busy: refreshing }}
                  disabled={refreshing}
                  onPress={onRefresh}
                  style={styles.retryButton}>
                  <IconLabel icon="refresh" style={styles.retryText}>
                    {t(refreshing ? 'common.loading' : 'common.retry')}
                  </IconLabel>
                </Pressable>
              </View>
            )}

            {showRecents && (
              <View style={styles.recentWrap}>
                <View style={[styles.recentHead, dir.row]}>
                  <Text style={[styles.sectionTitle, dir.text]}>{t('browse.recent')}</Text>
                  <Pressable
                    onPress={() => {
                      tap();
                      clearRecentSearches();
                      track('search_recents_cleared', { count: recentSearches.length });
                    }}
                    hitSlop={8}
                    accessibilityRole="button">
                    <IconLabel icon="trash" style={styles.recentClear}>{t('browse.clearAll')}</IconLabel>
                  </Pressable>
                </View>
                {recentSearches.map((q) => (
                  <View
                    key={q.toLowerCase()}
                    style={[
                      styles.recentRow,
                      { flexDirection: dir.isRtl ? 'row-reverse' : 'row' },
                    ]}>
                    <Pressable
                      onPress={() => runRecentSearch(q)}
                      style={({ pressed }) => [
                        styles.recentSearchHit,
                        { flexDirection: dir.isRtl ? 'row-reverse' : 'row' },
                        pressed && { opacity: 0.85 },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={t('browse.searchAgain', { query: q })}>
                      <Icon name="history" size={16} color={colors.ink3} />
                      <Text style={[styles.recentText, dir.text]} numberOfLines={1}>
                        {q}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        tap();
                        forgetSearch(q);
                      }}
                      style={styles.forgetSearchButton}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={t('browse.forgetSearch', { query: q })}>
                      <Icon name="close" size={15} color={colors.ink3} />
                    </Pressable>
                  </View>
                ))}
              </View>
            )}

            {/* A failed dish search is stated rather than rendered as "no
                dishes match" — the difference matters, and only one of them has
                a retry. */}
            {(searchingDishes || waitingForFlags) && <Text accessibilityLiveRegion="polite" style={[styles.menuSub, dir.text]}>{t('journey.searching')}</Text>}
            {visibleMenuSearchFailed && (
              <View accessibilityRole="alert" style={styles.catalogError}>
                <Text style={styles.catalogErrorText}>{t('common.error')}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setCatalogRefreshGeneration((generation) => generation + 1)}
                  style={styles.retryButton}>
                  <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
                </Pressable>
              </View>
            )}

            {displayedMenuMatches.length > 0 && (
              <View style={styles.menuMatchWrap}>
                <Text style={[styles.sectionTitle, dir.text]}>
                  {t('browse.dishesCount', { count: displayedMenuMatches.length })}
                </Text>
                {displayedMenuMatches.map((m) => (
                  <Pressable
                    key={m.item.id}
                    onPress={() => {
                      tap();
                      // Following a dish through is a completed search, even
                      // though the user never pressed the keyboard's search key.
                      commitSearch(query);
                      router.push(`/item/${m.item.id}` as never);
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.menuRow, dir.row, pressed && { opacity: 0.85 }]}>
                    <MenuPhoto uri={m.item.image} style={styles.menuImg} size={25} restaurant={m.restaurant} />
                    <View style={{ flex: 1 }}>
                      <Text {...dir.nameProps} style={[styles.menuName, dir.nameText]} numberOfLines={1}>
                        {m.item.name}
                      </Text>
                      <Text style={[styles.menuSub, dir.text]} numberOfLines={1}>
                        {m.restaurant.name}
                      </Text>
                    </View>
                    <Text style={styles.menuPrice}>{formatEgp(m.item.priceEgp, locale)}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {menuResult.more && !searchingDishes && trimmedQuery === menuResult.query && (
              <Pressable accessibilityRole="button" onPress={() => setLimit(current => current + 12)} style={styles.retryButton}>
                <Text style={styles.retryText}>{t('journey.more')}</Text>
              </Pressable>
            )}

            {/* A count, and the heading that separates dishes from places. Both
                only once something is actually narrowing the list — an
                unfiltered browse does not need to be told how many merchants
                exist. */}
            {isSearching && filtered.length > 0 && (
              <Text style={[styles.sectionTitle, dir.text]}>
                {t('browse.restaurantsCount', { count: filtered.length })}
              </Text>
            )}
            {placement.sponsor && (
              <View key={placement.sponsor.id} testID="browse-sponsored" onLayout={placement.onCard}>
                <RestaurantCard sponsored restaurant={placement.sponsor.restaurant}
                  onOpen={() => { placement.onOpen(); if (trimmedQuery) commitSearch(query); }} />
              </View>
            )}
          </View>
        }
        renderItem={({ item }) => (
          <RestaurantCard
            restaurant={item}
            // Opening a restaurant off the back of a query is the strongest
            // signal the search was worth remembering. Gated on the QUERY, not
            // on isSearching — arriving via a filter alone is not a search.
            onOpen={trimmedQuery.length > 0 ? () => commitSearch(query) : undefined}
          />
        )}
        ListEmptyComponent={
          // A pending or failed catalog is not an empty set of results.
          placement.sponsor || plan.awaitingDirectory || products.pending || products.failed || products.matches.length > 0 ||
          catalogStatus !== 'ready' || searchingDishes || waitingForFlags || visibleMenuSearchFailed ? null : (
            <View testID="browse-catalog-empty" style={styles.emptyWrap}>
              {emptyState === 'noRestaurants' ? (
                <>
                  <Text accessibilityLiveRegion="polite" style={styles.emptyTitle}>{t('home.emptyBody')}</Text>
                  <Pressable testID="browse-refresh-empty" accessibilityRole="button"
                    accessibilityLabel={t('common.retry')}
                    disabled={refreshing} accessibilityState={{ busy: refreshing, disabled: refreshing }}
                    onPress={onRefresh} style={styles.retryButton}>
                    <IconLabel icon="refresh" style={styles.retryText}>{t(refreshing ? 'common.loading' : 'common.retry')}</IconLabel>
                  </Pressable>
                </>
              ) : dietaryFilterFailed ? (
                // The filter did not exclude everything — it failed. Saying
                // "nothing matches these filters" would send the user to clear
                // filters that were never applied.
                <>
                  <Text style={styles.emptyTitle}>{t('common.error')}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setCatalogRefreshGeneration((generation) => generation + 1)}
                    style={styles.retryButton}>
                    <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
                  </Pressable>
                </>
              ) : displayedMenuMatches.length > 0 ? (
                // Dishes DID match, so this is not a dead end and does not
                // deserve the full treatment — just an explanation of why the
                // places list under the dishes is empty.
                <Text style={styles.emptyBody}>{t('browse.emptyDishesOnly')}</Text>
              ) : (
                <>
                  <Text style={styles.emptyTitle}>
                    {emptyState === 'filtered'
                      ? t('browse.emptyFiltered')
                      : emptyState === 'query'
                        ? t('browse.emptyQuery', { query: trimmedQuery })
                        : t('browse.empty')}
                  </Text>
                  {emptyState === 'filtered' ? (
                    <Pressable
                      onPress={clearFilters}
                      style={({ pressed }) => [styles.emptyBtn, pressed && { opacity: 0.9 }]}
                      accessibilityRole="button">
                      <IconLabel icon="close" style={styles.emptyBtnText}>{t('browse.clearFilters')}</IconLabel>
                    </Pressable>
                  ) : (
                    emptyState === 'query' && (
                      <Text style={styles.emptyBody}>{t('browse.emptyQueryHint')}</Text>
                    )
                  )}
                </>
              )}
            </View>
          )
        }
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  top: {
    paddingHorizontal: 20,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  budgetPrompt: { alignSelf: 'flex-start', alignItems:'center', paddingHorizontal:12, minHeight:44, gap:5, marginTop:5, backgroundColor:colors.seaSoft, borderRadius:20 },
  budgetText: { color: colors.sea, fontWeight: '600', flexShrink: 1 },
  cuisineRow: { gap: 6, paddingTop: 14, paddingBottom: 8, paddingHorizontal: 2 },
  flagRow: { gap: 8, paddingTop: 4, paddingBottom: 14, alignItems: 'center' },
  sortDivider: { width: 1, height: 22, backgroundColor: colors.line2, marginHorizontal: 4 },
  menuMatchWrap: { gap: 6, marginBottom: 14 },
  sectionTitle: {
    fontSize: font.sizes.sm,
    color: colors.ink3,
    fontWeight: font.weights.bold,
    letterSpacing: 1,
    textTransform: 'uppercase',
    paddingTop: 10,
    paddingBottom: 4,
  },
  recentWrap: { gap: 2, marginBottom: 10 },
  recentHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  // ink2, not ink3: this is the only way to remove history, so it has to be
  // legible rather than decorative. ink3 is a 5.2:1 hint colour; a control that
  // destroys data should not read as a hint.
  recentClear: {
    fontSize: font.sizes.sm,
    color: colors.ink2,
    fontWeight: font.weights.bold,
  },
  recentRow: {
    alignItems: 'center',
    gap: 2,
  },
  recentSearchHit: {
    flex: 1,
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  forgetSearchButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  recentText: { flex: 1, fontSize: font.sizes.lg, color: colors.ink },
  emptyWrap: { paddingTop: 48, alignItems: 'center', gap: 10, paddingHorizontal: 24 },
  emptyTitle: {
    fontSize: font.sizes.lg,
    color: colors.ink,
    fontWeight: font.weights.bold,
    textAlign: 'center',
  },
  emptyBody: { fontSize: font.sizes.md, color: colors.ink2, textAlign: 'center', lineHeight: 20 },
  // From main's catalog-error work, converted into the makeStyles factory:
  // left at module scope it would have closed over a frozen light palette.
  catalogError: {
    alignItems: 'center',
    gap: 8,
    padding: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.bgSoft,
  },
  catalogErrorText: {
    color: colors.ink2,
    fontSize: font.sizes.md,
    textAlign: 'center',
  },
  retryButton: {
    minHeight: 44,
    marginTop: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    borderRadius: radius.lg,
    backgroundColor: colors.accent,
  },
  // onAccent, not white: the label sits on a filled accent control, which is the
  // token split dark mode introduced for exactly this case.
  retryText: {
    color: colors.onAccent,
    fontSize: font.sizes.md,
    fontWeight: font.weights.bold,
  },
  emptyBtn: {
    marginTop: 4,
    backgroundColor: colors.ink,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: radius.lg,
  },
  // onInk, not white: `ink` inverts between themes, so a label pinned to
  // near-white disappears on the light fill the dark theme uses.
  emptyBtnText: { color: colors.onInk, fontWeight: font.weights.bold, fontSize: font.sizes.md },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  menuImg: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  menuName: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  menuSub: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },
  menuPrice: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
}));
