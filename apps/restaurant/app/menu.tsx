import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToast } from '../src/components/Toast';
import { isManagerPlus } from '../src/capabilities';
import { BusyPrep } from '../src/components/BusyPrep';
import { ChoiceStock } from '../src/components/ChoiceStock';
import { Icon } from '../src/components/Icon';
import { getMyKitchen } from '../src/orders';
import { getMenuItems, setItemAvailability, type MenuItem } from '../src/menu';
import { font, radius, spacing } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';
import { useLocale } from '../src/locale';
import { captureError } from '../src/lib/crash';
import { operationalErrorKey } from '../src/operationalErrors';

/**
 * Menu availability screen ("86-ing"). Staff flip a dish out-of-stock from the
 * tablet; place_order enforces `is_available`, so new orders for a sold-out item
 * are rejected immediately. Optimistic toggle with rollback on failure.
 */
export default function Menu() {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { direction, isRtl, t } = useLocale();

  const requestNumber = useRef(0);
  const selectedBrand = useRef<string | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [failed, setFailed] = useState(false);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const stockWrites = useRef(new Set<string>());
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  // [P06 Stage 3] Multi-brand 86 fix: this screen silently operated on the
  // LOWEST-id brand only, so a cloud-kitchen operator could never 86 an item
  // on brand two — the switch flipped the wrong storefront's menu. The brand
  // now comes from an explicit selector (single-brand accounts see no chips
  // and behave exactly as before: the default IS the lowest id).
  const [brands, setBrands] = useState<{ restaurantId: string; shortName: string }[]>([]);
  const [selectedBrandId, setSelectedBrandId] = useState<string | null>(null);

  const load = useCallback(
    async (brandId: string | null = selectedBrand.current) => {
      const request = ++requestNumber.current;
      try {
        const kitchen = await getMyKitchen();
        if (request !== requestNumber.current) return;
        if (!kitchen || kitchen.brands.length === 0) {
          setItems([]);
          setSelectedBrandId(null);
          setFailed(false);
          return;
        }
        const sorted = [...kitchen.brands].sort((a, b) =>
          a.restaurantId.localeCompare(b.restaurantId),
        );
        setBrands(
          kitchen.isMultiBrand
            ? sorted.map((b) => ({ restaurantId: b.restaurantId, shortName: b.shortName }))
            : [],
        );
        const target =
          brandId && sorted.some((b) => b.restaurantId === brandId)
            ? brandId
            : sorted[0].restaurantId;
        selectedBrand.current = target;
        setSelectedBrandId(target);
        setCanManage(isManagerPlus(sorted.find(b => b.restaurantId === target)?.staffRole));
        const rows = await getMenuItems(target);
        if (request !== requestNumber.current) return;
        setItems(rows);
        setFailed(false);
      } catch (e) {
        if (request !== requestNumber.current) return;
        setFailed(true);
        captureError(e, {
          where: 'restaurant.menu.load',
          requestedRestaurantId: brandId ?? null,
        });
        toast(t(operationalErrorKey('menuLoad')), 'error');
      } finally {
        if (request === requestNumber.current) setLoading(false);
      }
    },
    [toast, t],
  );

  const selectBrand = useCallback(
    (brandId: string) => {
      if (brandId === selectedBrandId) return;
      selectedBrand.current = brandId;
      setItems([]);
      setLoading(true);
      void load(brandId);
    },
    [selectedBrandId, load],
  );

  useEffect(() => {
    void load();
    return () => { requestNumber.current++; };
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load(selectedBrandId);   // keep the operator's brand selection
    setRefreshing(false);
  }, [load, selectedBrandId]);

  const toggle = useCallback(
    async (item: MenuItem) => {
      if (stockWrites.current.has(item.id)) return;
      stockWrites.current.add(item.id);
      const next = !item.is_available;
      setBusyIds(new Set(stockWrites.current));
      try {
        await setItemAvailability(item.id, next);
        setItems(prev => prev.map(i => i.id === item.id ? { ...i, is_available: next } : i));
      } catch (e) {
        // A lost response may follow a committed write. Read stock from the same brand.
        if (selectedBrand.current === item.restaurant_id) await load(item.restaurant_id);
        captureError(e, {
          where: 'restaurant.menu.setAvailability',
          itemId: item.id,
          intendedAvailable: next,
        });
        toast(t(operationalErrorKey('menuUpdate')), 'error');
      } finally {
        stockWrites.current.delete(item.id);
        setBusyIds(new Set(stockWrites.current));
      }
    },
    [toast, t, load],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) => i.name.toLowerCase().includes(q));
  }, [items, query]);

  const outCount = useMemo(() => items.filter((i) => !i.is_available).length, [items]);

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction }}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ width: '100%', maxWidth: 840, alignSelf: 'center', padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl, gap: spacing.sm }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
      >
        {brands.length > 0 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {brands.map((b) => {
              const active = b.restaurantId === selectedBrandId;
              return (
                <Pressable
                  key={b.restaurantId}
                  onPress={() => selectBrand(b.restaurantId)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t('menu.brandA11y', { brand: b.shortName })}
                  style={{
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRadius: radius.lg,
                    borderWidth: 1,
                    minHeight: 48, justifyContent: 'center',
                    borderColor: active ? colors.accent : colors.line,
                    backgroundColor: active ? colors.accent : colors.surface,
                  }}
                >
                  <Text style={{ fontSize: font.sizes.xs, fontWeight: '800', color: active ? colors.onAccent : colors.ink, writingDirection: 'ltr' }}>
                    {b.shortName}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {selectedBrandId && <BusyPrep key={selectedBrandId} restaurantId={selectedBrandId} editable={canManage} />}
        {failed && <Pressable accessibilityRole="button" onPress={refresh} style={{ minHeight: 48, justifyContent: 'center' }}>
          <Text style={{ color: colors.redText }}>{t('menu.loadError')} · {t('home.retry')}</Text>
        </Pressable>}
        {!failed && <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginVertical: spacing.sm }}>
          <Icon name={outCount ? 'alert' : 'check'} size={20} color={outCount ? colors.amberText : colors.greenText} />
          <Text style={{ flex: 1, fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink, writingDirection: direction }}>
          {outCount === 0
            ? t('menu.allAvailable')
            : outCount === 1
              ? t('menu.outCountOne')
              : t('menu.outCountMany', { count: outCount })}
          </Text>
        </View>}

        <TextInput
          value={query}
          onChangeText={setQuery}
          accessibilityLabel={t('menu.search')}
          placeholder={t('menu.search')}
          placeholderTextColor={colors.ink3}
          style={{
            borderWidth: 1,
            borderColor: colors.line,
            borderRadius: radius.lg,
            paddingHorizontal: spacing.md,
            minHeight: 48,
            marginBottom: spacing.sm,
            paddingVertical: spacing.sm,
            backgroundColor: colors.surface,
            color: colors.ink,
            fontSize: font.sizes.base,
            textAlign: isRtl ? 'right' : 'left',
            writingDirection: direction,
          }}
        />

        {failed && items.length === 0 ? null : filtered.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: spacing.xxxl * 2, gap: spacing.sm }}>
            <Icon name="restaurant" size={36} color={colors.ink3} accessibilityLabel={t('menu.noItemsA11y')} />
            <Text style={{ fontSize: font.sizes.base, color: colors.ink2 }}>
              {items.length === 0 ? t('menu.noItems') : t('menu.noMatches')}
            </Text>
          </View>
        ) : (
          <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, overflow: 'hidden' }}>
            {filtered.map((item, index) => (
              <View key={item.id}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  borderTopWidth: index > 0 ? 1 : 0,
                  borderColor: colors.line,
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  minHeight: 72,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink, writingDirection: direction }}>
                    {item.name}
                  </Text>
                  <Text style={{ marginTop: 3, fontSize: font.sizes.sm, color: item.is_available ? colors.ink3 : colors.redText, fontWeight: item.is_available ? '400' : '700' }}>
                    <Text style={{ writingDirection: 'ltr' }}>{item.price_egp} EGP</Text>
                    {' · '}
                    {item.is_available ? t('menu.available') : t('menu.outOfStock')}
                  </Text>
                </View>
                <Switch
                  value={item.is_available}
                  onValueChange={() => toggle(item)}
                  disabled={failed || busyIds.has(item.id)}
                  trackColor={{ true: colors.green, false: colors.line }}
                  // Literal white: the thumb rides a coloured track, not a surface,
                  // so it should stay white on both themes like a native switch.
                  thumbColor={colors.white}
                  accessibilityLabel={t('menu.itemAvailabilityA11y', {
                    item: item.name,
                    availability: item.is_available ? t('menu.available') : t('menu.outOfStock'),
                  })}
                />
              </View>
              <ChoiceStock itemId={item.id} itemName={item.name} />
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
