import { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator, FlatList, Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { EmptyState } from '../../src/components/EmptyState';
import { Icon } from '../../src/components/Icon';
import { StoreBrand } from '../../src/components/StoreBrand';
import { StoreProductCard, StoreProductDetails } from '../../src/components/StoreProductCard';
import { filterProducts, indexProducts, productText } from '../../src/components/retailCatalogue';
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
  const { store: param } = useLocalSearchParams<{ store?: string | string[] }>();
  const store = isCatalogueStore(param) ? param : null;
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={[styles.screen, { paddingTop: insets.top + 6, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <ThemedStatusBar />
      {store ? <Snapshot key={store} store={store} /> : (
        <View style={styles.body}>
          <View style={[styles.nav, dir.row]}><BackButton size={44} /></View>
          <EmptyState icon="openStore" title={t('retail.invalid')} />
        </View>
      )}
    </View>
  );
}

function Snapshot({ store }: { store: Storefront }) {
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

  const failed = snapshot === 'failed';
  return (
    <View style={styles.body}>
      <View style={[styles.nav, dir.row]}>
        <BackButton size={44} material="toolbar" />
        <StoreBrand store={store} size={52} />
        <View style={styles.brandText}>
          <Text accessibilityRole="header" style={[styles.title, dir.text]}>{storefronts[store].name}</Text>
          <Text style={[styles.browseOnly, dir.text]}>{t('retail.browseOnly')}</Text>
        </View>
      </View>
      {snapshot === null ? (
        <View style={styles.loading} accessibilityState={{ busy: true }}>
          <ActivityIndicator color={colors.sea} />
          <Text style={styles.caption}>{t('common.loading')}</Text>
        </View>
      ) : failed || !snapshot.length ? (
        <ScrollView contentContainerStyle={[styles.fill, { paddingBottom: insets.bottom + 24 }]}>
          <Notice pharmacy={store === 'pharmacy'} />
          <EmptyState icon="openStore" title={t(failed ? 'retail.failed' : 'retail.empty')}
            body={failed ? t('retail.connection') : undefined}
            cta={{ label: t('common.retry'), onPress: () => setRevision(value => value + 1) }} />
        </ScrollView>
      ) : (
        <ProductGrid key={locale} store={store} products={snapshot} />
      )}
    </View>
  );
}

function Notice({ pharmacy }: { pharmacy: boolean }) {
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={styles.notice}>
      {pharmacy && <Text style={[styles.pharmacy, dir.text]}>{t('retail.pharmacy')}</Text>}
      <Text style={[styles.caption, dir.text]}>{t('retail.notice')}</Text>
    </View>
  );
}

const gutter = 16;
const gap = 12;

function ProductGrid({ store, products }: { store: Storefront; products: StoreProduct[] }) {
  const t = useT();
  const dir = useDirection();
  const locale = useSession(s => s.locale);
  const styles = useStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const list = useRef<FlatList<StoreProduct>>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [detail, setDetail] = useState<StoreProduct | null>(null);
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
    <StoreProductCard product={item} width={cardWidth} onOpen={openDetails} />, [cardWidth, openDetails]);
  const resetScroll = () => list.current?.scrollToOffset({ animated: false, offset: 0 });
  const changeQuery = (value: string) => {
    setQuery(value);
    resetScroll();
  };

  function chip(key: string | null, label: string, count: number) {
    const selected = key === category;
    const number = formatNumber(count, locale);
    return (
      <Pressable key={key ?? '__all__'} accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={[label, number].join(', ')}
        onPress={() => { setCategory(key); resetScroll(); }}
        style={({ pressed }) => [styles.chip, dir.row, selected && styles.selected, pressed && styles.pressed]}>
        <Text style={[styles.chipText, dir.text, selected && styles.selectedText]}>{label}</Text>
        <Text style={[styles.chipCount, selected && styles.selectedCount]}>{number}</Text>
      </Pressable>
    );
  }

  const filters = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      style={[styles.categories, { direction: dir.isRtl ? 'rtl' : 'ltr' }]} contentContainerStyle={styles.chips}>
      {chip(null, t('retail.all'), total)}
      {Array.from(index.categories, ([key, product]) =>
        chip(key, productText(product, locale).section, counts.get(key) ?? 0))}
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
            <Notice pharmacy={store === 'pharmacy'} />
            <Text accessibilityLiveRegion="polite" style={[styles.resultCount, dir.text]}>
              {t('retail.products', { count: formatNumber(items.length, locale) })}
            </Text>
          </>
        }
        ListEmptyComponent={
          <EmptyState icon="search" title={t('retail.noResults')}
            cta={{ label: t('browse.clearFilters'), onPress: () => { setCategory(null); changeQuery(''); } }} />
        }
      />
      {detail && <StoreProductDetails product={detail} pharmacy={store === 'pharmacy'} onClose={() => setDetail(null)} />}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  screen: { flex: 1 },
  body: { flex: 1, width: '100%', maxWidth: 900, alignSelf: 'center' },
  nav: { alignItems: 'center', gap: 12, paddingHorizontal: gutter, paddingBottom: 12 },
  brandText: { flex: 1, gap: 3 },
  title: { color: colors.ink, fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold },
  browseOnly: { color: colors.sea, fontSize: font.sizes.md, fontWeight: font.weights.semibold },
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
  chipText: { color: colors.ink, fontWeight: font.weights.semibold, fontSize: font.sizes.md },
  chipCount: { color: colors.ink2, fontSize: font.sizes.sm, fontVariant: ['tabular-nums'] },
  selectedText: { color: colors.onInk },
  selectedCount: { color: colors.onInkMuted },
  list: { flexGrow: 1, paddingHorizontal: gutter, rowGap: gap },
  row: { gap },
  notice: { backgroundColor: colors.seaSoft, paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.md, gap: 4 },
  pharmacy: { fontSize: font.sizes.lg, color: colors.accentText, fontWeight: font.weights.bold },
  caption: { fontSize: font.sizes.md, color: colors.ink2, lineHeight: 20 },
  resultCount: { marginTop: 14, fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
}));
