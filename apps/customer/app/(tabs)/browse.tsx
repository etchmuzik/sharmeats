import { restaurantMatchesQuery } from '../../src/lib/catalogLanguage';
import { IconLabel } from '../../src/components/IconLabel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Image,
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
import { useCoastalType } from '../../src/lib/useCoastalType';
import { parseMealBudget } from '../../src/lib/mealBudget';
import { findPricedMeals } from '../../src/lib/findPricedMeals';
import { CuisinePill } from '../../src/components/CuisinePill';
import { BROWSE_CUISINES } from '../../src/components/CuisineArtwork';
import { CuisineChip } from '../../src/components/CuisineChip';
import { RestaurantCard } from '../../src/components/RestaurantCard';
import { Icon, type IconName } from '../../src/components/Icon';
import { db } from '../../src/data';
import type { Cuisine, ItemFlag, MenuItem, Restaurant } from '../../src/data/types';
import { useT } from '../../src/i18n';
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

// 'recommended' keeps the backend's default ordering (rating-weighted).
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
  const { q, category } = useLocalSearchParams<{q?: string; category?: string}>();
  useEffect(() => {
    const filter = BROWSE_CUISINES.find(choice => choice === category);
    if (filter) setCuisine(filter);
  }, [category]);
  const [query, setQuery] = useState(typeof q === 'string' ? q : '');
  const searchInput = useRef<TextInput>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const railDirection = dir.isRtl ? 'rtl' : 'ltr';
  const face = useCoastalType();
  useEffect(() => { if (typeof q === 'string') setQuery(q); }, [q]);
  const [all, setAll] = useState<Restaurant[]>([]);
  const [menuResult, setMenuResult] = useState({query: '', rows: [] as MenuMatch[]});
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
        const ids = await db.menus.restaurantIdsForFlags(selectedFlags);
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
      const r = await db.restaurants.list();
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
  const debouncedQuery = useDebounce(query, 600);

  // Cross-restaurant dish search goes through Package 07's visibility-scoped,
  // bounded RPC, then hydrates only the returned rows against the restaurant
  // list already loaded — so a result set costs one round trip, not one per
  // merchant.
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (q.length < 2 || all.length === 0) {
      setMenuResult({query:q, rows:[]});
      setMenuSearchFailed(false);
      return;
    }
    let cancelled = false;
    setMenuSearchFailed(false);
    (async () => {
      try {
        const restaurantsById = new Map(all.map((restaurant) => [restaurant.id, restaurant]));
        const budget = parseMealBudget(q);
        const items = budget ? await findPricedMeals(budget) : await db.menus.search(q, 12);
        const matches = items.flatMap((item): MenuMatch[] => {
          const restaurant = restaurantsById.get(item.restaurantId);
          return restaurant ? [{ item, restaurant }] : [];
        });
        // A slower earlier request must not overwrite a newer result.
        if (!cancelled) setMenuResult({query:q, rows:matches});
      } catch {
        if (!cancelled) {
          setMenuResult({query:q, rows:[]});
          setMenuSearchFailed(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [all, debouncedQuery, catalogRefreshGeneration]);

  // Analytics: one event per settled search rather than one per keystroke. We log
  // only the query length — never the raw text — to avoid capturing PII.
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (q.length < 2) return;
    track('search_performed', { queryLength: q.length });
  }, [debouncedQuery]);

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    const result = all.filter((r) => {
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
      return restaurantMatchesQuery(r, q, locale);
    });
    // filter() already copied, so in-place sort is safe. Catalog is small
    // (curated ~20 merchants) — client-side sorting is fine.
    if (sort === 'rating') result.sort((a, b) => b.rating - a.rating);
    else if (sort === 'fee') result.sort((a, b) => a.deliveryFeeEgp - b.deliveryFeeEgp);
    else if (sort === 'fastest') result.sort((a, b) => a.prepTimeLow - b.prepTimeLow);
    return result;
  }, [all, cuisine, query, activeFlags, activeFlagKey, flagResult, openNow, sort, locale]);

  const trimmedQuery = query.trim();

  // While the debounce is still catching up, the results on screen belong to a
  // query the user has already changed. Showing them would caption the new query
  // with the old query's dishes.
  const displayedMenuMatches = trimmedQuery === menuResult.query ? menuResult.rows.filter(({item,restaurant}) =>
    (!openNow || effectiveIsOpen(restaurant)) &&
    (cuisine === 'all' || restaurant.cuisines.includes(cuisine)) &&
    [...activeFlags].every(flag => item.flags.includes(flag))) : [];
  const visibleMenuSearchFailed = trimmedQuery === debouncedQuery.trim() && menuSearchFailed;

  // How many filters are narrowing the list. This drives the empty state:
  // "nothing matches what you typed" and "your filters excluded everything" are
  // different problems, and only the second one has a fix the user can act on.
  // Sort is excluded — it reorders, it never removes.
  const activeFilterCount = (openNow ? 1 : 0) + activeFlags.size + (cuisine !== 'all' ? 1 : 0);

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
  const showRecents = trimmedQuery.length === 0 && recentSearches.length > 0;
  const isSearching = trimmedQuery.length > 0 || activeFilterCount > 0;

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.top, { paddingTop: insets.top + 14 }]}>
        <Text accessibilityRole="header" style={[styles.title, dir.text, { fontFamily: face.regular, fontWeight:'400', fontSize:36 }]}>{t('coast.searchTitle')}</Text>
        <View style={[styles.searchBox, dir.row, searchFocused && styles.searchFocused]}>
          <Icon name="search" size={19} color={colors.ink3} />
          <TextInput
            ref={searchInput}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            value={query}
            onChangeText={setQuery}
            placeholder={t('home.searchHint')}
            placeholderTextColor={colors.ink3}
            style={[styles.input, dir.text]}
            accessibilityLabel={t('home.searchHint')}
            returnKeyType="search"
            onSubmitEditing={() => commitSearch(query)}
          />
          {trimmedQuery.length > 0 && (
            <Pressable
              onPress={() => {
                tap();
                setQuery('');
                searchInput.current?.focus();
              }}
              style={styles.clearSearch}
              accessibilityRole="button"
              accessibilityLabel={t('browse.clearSearch')}>
              <Icon name="close" size={16} color={colors.ink3} />
            </Pressable>
          )}
        </View>
        {!trimmedQuery && <Pressable style={[styles.budgetPrompt, dir.row, { alignSelf: dir.alignStart }]} accessibilityRole="button"
          onPress={() => setQuery(t('coast.budgetQuery'))}>
          <Icon name="search" size={14} color={colors.sea}/><Text style={styles.budgetText}>{t('coast.budgetQuery')}</Text>
        </Pressable>}
        {/* Set the scroll origin as well as the order so Arabic starts with All. */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ direction: railDirection }}
          contentContainerStyle={styles.cuisineRow}>
          {BROWSE_CUISINES.map((c) => (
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
          horizontal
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
        data={filtered}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 + insets.bottom, gap: 12 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <View>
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
                <Text style={styles.sectionTitle}>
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
                    {m.item.image ? <Image accessible={false} source={{ uri: m.item.image }} style={styles.menuImg} /> :
                      <View style={[styles.menuImg, styles.noPhoto]}>
                        <Icon name={m.restaurant.verticalId === 'pharmacy' ? 'pill' : m.restaurant.verticalId === 'grocery' ? 'basket' : 'mealReady'} size={25} />
                      </View>}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.menuName} numberOfLines={1}>
                        {m.item.name}
                      </Text>
                      <Text style={styles.menuSub} numberOfLines={1}>
                        {m.restaurant.name}
                      </Text>
                    </View>
                    <Text style={styles.menuPrice}>{formatEgp(m.item.priceEgp, locale)}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {/* A count, and the heading that separates dishes from places. Both
                only once something is actually narrowing the list — an
                unfiltered browse does not need to be told how many merchants
                exist. */}
            {isSearching && filtered.length > 0 && (
              <Text style={styles.sectionTitle}>
                {t('browse.restaurantsCount', { count: filtered.length })}
              </Text>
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
          catalogStatus !== 'ready' ? null : (
            <View testID="browse-catalog-empty" style={styles.emptyWrap}>
              {dietaryFilterFailed ? (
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
                    {activeFilterCount > 0
                      ? t('browse.emptyFiltered')
                      : trimmedQuery.length > 0
                        ? t('browse.emptyQuery', { query: trimmedQuery })
                        : t('browse.empty')}
                  </Text>
                  {/* Filters are the only empty state with a fix the user can
                      act on, so it gets a button rather than a suggestion. */}
                  {activeFilterCount > 0 ? (
                    <Pressable
                      onPress={clearFilters}
                      style={({ pressed }) => [styles.emptyBtn, pressed && { opacity: 0.9 }]}
                      accessibilityRole="button">
                      <IconLabel icon="close" style={styles.emptyBtnText}>{t('browse.clearFilters')}</IconLabel>
                    </Pressable>
                  ) : (
                    trimmedQuery.length > 0 && (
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
  title: {
    fontSize: 32,
    fontWeight: font.weights.extrabold,
    letterSpacing: -0.8,
    color: colors.ink,
  },
  budgetPrompt: { alignSelf: 'flex-start', alignItems:'center', paddingHorizontal:12, minHeight:44, gap:5, marginTop:5, backgroundColor:colors.seaSoft, borderRadius:20 },
  budgetText: {color:colors.sea,fontWeight:'600'},
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    minHeight: 48,
    marginTop: 14,
  },
  searchFocused: { borderColor: colors.accent },
  clearSearch: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  input: { flex: 1, minWidth: 0, minHeight: 44, fontSize: font.sizes.lg, color: colors.ink, paddingVertical: 6 },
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
  noPhoto: { alignItems: 'center', justifyContent: 'center' },
  menuImg: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  menuName: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  menuSub: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },
  menuPrice: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
}));
