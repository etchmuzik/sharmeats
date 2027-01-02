import { useCatalogueDelivery, useStoreRoute } from '../../src/components/useCatalogueDelivery';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator, FlatList, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { EmptyState } from '../../src/components/EmptyState';
import { Icon } from '../../src/components/Icon';
import { initialProductSelection } from '../../src/components/storeSearch';
import { StoreBrand } from '../../src/components/StoreBrand';
import { StoreProductCard, StoreProductDetails } from '../../src/components/StoreProductCard';
import { bakeryProducts, filterProducts, indexProducts, productText } from '../../src/components/retailCatalogue';
import { isCatalogueStore, listStoreProducts, type StoreProduct } from '../../src/data/supabase/storeCatalogues';
import { useT } from '../../src/i18n';
import { useDirection } from '../../src/lib/direction';
import { formatNumber } from '../../src/lib/format';
import { storefronts, type Storefront } from '../../src/lib/ownedStorefronts';
import { readWithDeadline } from '../../src/lib/readWithDeadline';
import { useSession } from '../../src/store/session';
import { font, radius } from '../../src/theme';
import { makeStyles, ThemedStatusBar, useThemeColors } from '../../src/themeProvider';

export default function StoreCatalogue() {
  const { store: param, department } = useLocalSearchParams<{
    store?: string | string[]; department?: string | string[];
  }>();
  const store = isCatalogueStore(param) ? param : null;
  const bakery = store === 'groceries' && department === 'bakery';
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={[styles.screen, { paddingTop: insets.top + 6, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <ThemedStatusBar />
      {store ? <Snapshot key={bakery ? 'bakery' : store} store={store} startInBakery={bakery} /> : (
        <View style={styles.body}>
          <View style={[styles.nav, dir.row]}><BackButton size={44} /></View>
          <EmptyState icon="openStore" title={t('retail.invalid')} />
        </View>
      )}
    </View>
  );
}

function Snapshot({ store, startInBakery }: { store: Storefront; startInBakery: boolean }) {
  const [bakery, setBakery] = useState(startInBakery);
  const t = useT();
  const locale = useSession(s => s.locale);
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const insets = useSafeAreaInsets();
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<StoreProduct[] | 'failed' | null>(null);

  // No address or customer information is needed to browse this public snapshot.
  // Changing stores remounts this reader. A late response can't replace the next catalogue.
  useFocusEffect(useCallback(() => {
    const request = new AbortController();
    setSnapshot(null);
    readWithDeadline(() => listStoreProducts(store), request.signal).then(products => {
      if (!request.signal.aborted) setSnapshot(products);
    }).catch(() => {
      if (!request.signal.aborted) setSnapshot('failed');
    });
    return () => {
      request.abort();
      setSnapshot(null);
    };
  }, [store, revision]));

  const delivery = useCatalogueDelivery(revision, store);
  const canCheck = delivery?.includes(store);
  const route = useStoreRoute(store);
  const failed = snapshot === 'failed';
  const baked = useMemo(() => Array.isArray(snapshot) && store === 'groceries' ? bakeryProducts(snapshot) : [],
    [snapshot, store]);
  return (
    <View style={styles.body}>
      <View style={[styles.nav, dir.row]}>
        <BackButton size={44} material="toolbar" />
        <StoreBrand store={bakery ? 'bakery' : store} size={52} />
        <View style={styles.brandText}>
          <Text accessibilityRole="header" style={[styles.title, dir.text]}>{bakery ? t('retail.bakeryName') : storefronts[store].name}</Text>
          {delivery && !canCheck && (
            <Text style={[styles.storeStatus, dir.text]}>{bakery ? storefronts.groceries.name + ' · ' : ''}{t('restaurant.closed')}</Text>
          )}
        </View>
      </View>
      {canCheck && (
        <View style={styles.delivery}>
          {route.state === 'unavailable' &&
            <Text accessibilityLiveRegion="polite" style={[styles.storeStatus, dir.text]}>{t('store.unavailable')}</Text>}
          <Pressable accessibilityRole="button" testID={'check-delivery-' + store} disabled={route.busy}
            accessibilityState={{ busy: route.busy, disabled: route.busy }}
            onPress={route.state === 'unavailable' ? route.chooseAddress : route.open} style={styles.checkDelivery}>
            <Text style={[styles.checkText, dir.text]}>
              {t(route.busy ? 'store.checking' : route.state === 'failed' ? 'common.retry'
                : !route.addressId || route.state === 'unavailable' ? 'address.chooseAddress' : 'store.checkAvailability')}
            </Text>
          </Pressable>
        </View>
      )}
      {snapshot === null ? (
        <View style={styles.loading} accessibilityState={{ busy: true }}>
          <ActivityIndicator color={colors.sea} />
          <Text style={styles.caption}>{t('common.loading')}</Text>
        </View>
      ) : failed || !snapshot.length ? (
        <ScrollView contentContainerStyle={[styles.fill, { paddingBottom: insets.bottom + 24 }]}>
          <EmptyState icon="openStore" title={t(failed ? 'retail.failed' : 'retail.empty')}
            body={failed ? t('retail.connection') : undefined}
            cta={{ label: t('common.retry'), onPress: () => setRevision(value => value + 1) }} />
        </ScrollView>
      ) : (
        <ProductGrid key={locale + (bakery ? '-bakery' : '')} store={store} products={bakery ? baked : snapshot}
          bakery={bakery} bakeryCount={baked.length} onDepartment={setBakery} />
      )}
    </View>
  );
}

const gutter = 16;
const gap = 12;

function ProductGrid({ store, products, bakery, bakeryCount, onDepartment }: {
  store: Storefront; products: StoreProduct[]; bakery: boolean; bakeryCount: number;
  onDepartment: (bakery: boolean) => void;
}) {
  const t = useT();
  const dir = useDirection();
  const locale = useSession(s => s.locale);
  const styles = useStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const list = useRef<FlatList<StoreProduct>>(null);
  const { sku } = useLocalSearchParams<{ sku?: string | string[] }>();
  const [selection] = useState(() => initialProductSelection(products, sku));
  const [query, setQuery] = useState(selection.query);
  const [category, setCategory] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<StoreProduct | null>(selection.detail);
  const index = useMemo(() => indexProducts(products), [products]);
  const { items, counts, total } = useMemo(() => filterProducts(index, store, query, category), [index, store, query, category]);

  const available = Math.min(width - insets.left - insets.right, 900) - 2 * gutter;
  const columns = Math.max(1, Math.min(4, Math.floor((available + gap) / (148 * Math.max(fontScale, 1) + gap))));
  const cardWidth = Math.floor((available - (columns - 1) * gap) / columns);
  const openDetails = useCallback((product: StoreProduct) => {
    Keyboard.dismiss();
    setDetail(product);
  }, []);
  const renderItem = useCallback(({ item }: { item: StoreProduct }) =>
    <StoreProductCard store={store} product={item} width={cardWidth} onOpen={openDetails} />, [cardWidth, openDetails, store]);
  const resetScroll = () => list.current?.scrollToOffset({ animated: false, offset: 0 });
  const changeQuery = (value: string) => {
    setExpanded(false);
    setQuery(value);
    resetScroll();
  };

  function chip(key: string | null, label: string, count: number) {
    const selected = key === category;
    const number = formatNumber(count, locale);
    return (
      <Pressable key={key ?? '__all__'} accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={[label, number].join(', ')}
        onPress={() => { setCategory(key); setExpanded(false); resetScroll(); }}
        style={({ pressed }) => [styles.chip, dir.row, selected && styles.selected, pressed && styles.pressed]}>
        <Text style={[styles.chipText, dir.text, selected && styles.selectedText]}>{label}</Text>
        <Text style={[styles.chipCount, selected && styles.selectedCount]}>{number}</Text>
      </Pressable>
    );
  }

  const sections = Array.from(index.categories, ([key, product]) => ({
    key, label: store === 'groceries' && key === 'Bakery' ? t('retail.pastries') : productText(product, locale).section,
  }));
  const showBakeryLink = !bakery && bakeryCount > 0 && !query.trim();
  // Keep the named department distinct from its smaller handful of sub-sections.
  const shortcuts = sections.filter(s => !showBakeryLink || s.key !== 'Bakery' || category === s.key);
  const active = shortcuts.findIndex(s => s.key === category);
  if (active > 0) shortcuts.unshift(...shortcuts.splice(active, 1));
  const sectionChips = (all: boolean) => (all
    ? sections.sort((a, b) => a.label.localeCompare(b.label, locale))
    : shortcuts.slice(0, 6)
  ).map(({ key, label }) => chip(key, label, counts.get(key) ?? 0));
  const filters = (
    <ScrollView key={category} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      style={[styles.categories, { direction: dir.isRtl ? 'rtl' : 'ltr' }]} contentContainerStyle={styles.chips}>
      {chip(null, t('retail.all'), total)}
      {(bakery || showBakeryLink) && (
        <Pressable accessibilityRole="button" testID="bakery-switch"
          onPress={() => { Keyboard.dismiss(); onDepartment(!bakery); }}
          style={({ pressed }) => [styles.chip, dir.row, pressed && styles.pressed]}>
          <StoreBrand store={bakery ? 'groceries' : 'bakery'} size={26} />
          <Text style={[styles.chipText, dir.text]}>{t(bakery ? 'retail.backToGrocery' : 'retail.bakeryName')}</Text>
          {!bakery && <Text style={styles.chipCount}>{formatNumber(bakeryCount, locale)}</Text>}
        </Pressable>
      )}
      {sectionChips(false)}
    </ScrollView>
  );
  const compact = height < 570 || fontScale > 1.35;
  return (
    <View style={styles.grid}>
      <View style={[styles.search, dir.row]}>
        <Icon name="search" size={19} color={colors.ink2} />
        <TextInput value={query} onChangeText={changeQuery} placeholder={t('retail.search')}
          accessibilityLabel={t('retail.search')} placeholderTextColor={colors.ink3} selectionColor={colors.sea}
          autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={[styles.input, dir.text]} />
        {!!query && (
          <Pressable accessibilityLabel={t('browse.clearSearch')} accessibilityRole="button"
            onPress={() => changeQuery('')} style={styles.clear}>
            <Icon name="close" size={18} />
          </Pressable>
        )}
      </View>
      {!compact && filters}
      <FlatList
        key={columns}
        ref={list}
        data={items}
        numColumns={columns}
        keyExtractor={product => product.sku}
        renderItem={renderItem}
        columnWrapperStyle={columns > 1 ? [styles.row, dir.row] : undefined}
        initialNumToRender={5}
        maxToRenderPerBatch={5}
        windowSize={5}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 32 }]}
        ListHeaderComponent={
          <>
            {compact && filters}
            <View style={[styles.summary, dir.row]}>
              <Text accessibilityLiveRegion="polite" style={[styles.resultCount, dir.text]}>
                {t('retail.products', { count: formatNumber(items.length, locale) })}
              </Text>
              {sections.length > 6 && (
                <Pressable testID="catalogue-sections" accessibilityRole="button" accessibilityState={{ expanded }}
                  onPress={() => { Keyboard.dismiss(); setExpanded(!expanded); }}
                  style={({ pressed }) => [styles.expand, dir.row, pressed && styles.pressed]}>
                  <Text style={[styles.expandLabel, dir.text]}>{t('retail.sections')}</Text>
                  <Text style={styles.expandLabel}>{expanded ? '−' : '+'}</Text>
                </Pressable>
              )}
            </View>
            {expanded && <View style={[styles.allSections, dir.row]}>{sectionChips(true)}</View>}
          </>
        }
        ListEmptyComponent={
          <EmptyState icon="search" title={t('retail.noResults')}
            cta={{ label: t('browse.clearFilters'), onPress: () => { setCategory(null); changeQuery(''); } }} />
        }
      />
      {detail && <StoreProductDetails product={detail} store={store} onClose={() => setDetail(null)} />}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  screen: { flex: 1 },
  body: { flex: 1, width: '100%', maxWidth: 900, alignSelf: 'center' },
  nav: { alignItems: 'center', gap: 12, paddingHorizontal: gutter, paddingBottom: 12 },
  brandText: { flex: 1, gap: 3 },
  title: { color: colors.ink, fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold },
  delivery: { gap: 6, marginHorizontal: gutter, marginBottom: 10 },
  checkDelivery: { minHeight: 46, paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.lg, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bgSoft },
  checkText: { color: colors.accentText, fontSize: font.sizes.md, fontWeight: font.weights.bold },
  storeStatus: { color: colors.ink2, fontSize: font.sizes.md, fontWeight: font.weights.semibold },
  loading: { flex: 1, gap: 12, alignItems: 'center', justifyContent: 'center' },
  fill: { flexGrow: 1, paddingHorizontal: gutter },
  grid: { flex: 1, minHeight: 0 },
  search: {
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line2, borderRadius: radius.pill,
    alignItems: 'center', marginHorizontal: gutter, gap: 10, paddingHorizontal: gutter, marginBottom: 10,
  },
  input: { flex: 1, minHeight: 46, minWidth: 0, fontSize: font.sizes.lg, color: colors.ink, paddingVertical: 8 },
  clear: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  categories: { flexGrow: 0, flexShrink: 0 },
  chips: { gap: 8, paddingHorizontal: gutter, paddingBottom: 12 },
  chip: {
    alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line,
  },
  selected: { backgroundColor: colors.ink, borderColor: colors.ink },
  pressed: { opacity: 0.75 },
  chipText: { flexShrink: 1, color: colors.ink, fontWeight: font.weights.semibold, fontSize: font.sizes.md },
  chipCount: { color: colors.ink2, fontSize: font.sizes.sm, fontVariant: ['tabular-nums'] },
  selectedText: { color: colors.onInk },
  selectedCount: { color: colors.onInkMuted },
  list: { flexGrow: 1, paddingHorizontal: gutter, rowGap: gap },
  row: { gap },
  caption: { fontSize: font.sizes.md, color: colors.ink2, lineHeight: 20 },
  summary: { minHeight: 46, marginTop: 5, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  expand: { maxWidth: '100%', minHeight: 44, gap: 6, alignItems: 'center', paddingHorizontal: 2 },
  expandLabel: { flexShrink: 1, fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.accentText },
  allSections: { flexWrap: 'wrap', gap: 8, paddingBottom: 12 },
  resultCount: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
}));
