import { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  AppState,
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
import { RestockTimer } from '../src/components/RestockTimer';
import { Icon } from '../src/components/Icon';
import { getMyKitchen } from '../src/orders';
import { getMenuItems, menuRefreshDelay, setItemAvailability, type MenuItem } from '../src/menu';
import { font, radius, spacing } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';
import { useLocale } from '../src/locale';
import { captureError } from '../src/lib/crash';
import { operationalErrorKey } from '../src/operationalErrors';

/**
 * The tablet shows verified dish stock and the kitchen's next restock deadline.
 */
export default function Menu() {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { direction, isRtl, t } = useLocale();

  const requestNumber = useRef(0);
  const pendingLoad = useRef<number | null>(null);
  const selectedBrand = useRef<string | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [failed, setFailed] = useState(false);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [timerFor, setTimerFor] = useState<string | null>(null);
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
      pendingLoad.current = request;
      try {
        const kitchen = await getMyKitchen();
        if (request !== requestNumber.current) return;
        if (!kitchen || kitchen.brands.length === 0) {
          selectedBrand.current = null;
          setItems([]);
          setBrands([]);
          setCanManage(false);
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
        if (pendingLoad.current === request) pendingLoad.current = null;
        if (request === requestNumber.current) setLoading(false);
      }
    },
    [toast, t],
  );

  const selectBrand = useCallback(
    (brandId: string) => {
      if (brandId === selectedBrandId) return;
      selectedBrand.current = brandId;
      setTimerFor(null);
      setItems([]);
      setLoading(true);
      void load(brandId);
    },
    [selectedBrandId, load],
  );

  useFocusEffect(useCallback(() => {
    void load();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    return () => { requestNumber.current++; subscription.remove(); };
  }, [load]));

  // Check the earliest deadline and other devices' overrides while this menu
  // is visible. Only a fresh read can return an expired dish to the menu.
  useFocusEffect(useCallback(() => {
    if (!selectedBrandId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function readStock() {
      if (!cancelled && AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
        && selectedBrand.current === selectedBrandId) await load(selectedBrandId);
      if (!cancelled) timer = setTimeout(() => void readStock(), 15_000);
    }
    timer = setTimeout(() => void readStock(), failed ? 15_000 : menuRefreshDelay(items));
    return () => { cancelled = true; clearTimeout(timer); };
  }, [failed, items, load, selectedBrandId]));

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load(selectedBrandId);   // keep the operator's brand selection
    setRefreshing(false);
  }, [load, selectedBrandId]);

  const toggle = useCallback(
    async (item: MenuItem, available: boolean, minutes?: number) => {
      if (stockWrites.current.has(item.id)) return;
      stockWrites.current.add(item.id);
      setBusyIds(new Set(stockWrites.current));
      try {
        const result = await setItemAvailability(item.id, available, minutes);
        if (selectedBrand.current !== result.item.restaurant_id) return;
        // Earlier full-menu reads must not overwrite a later verified change.
        setItems(prev => prev.map(i => i.id === item.id ? result.item : i));
        if (pendingLoad.current !== null) void load(item.restaurant_id);
        if (result.confirmed) setTimerFor(current => current === item.id ? null : current);
        else toast(t('menu.stockReadback'), 'info');
      } catch (e) {
        if (selectedBrand.current !== item.restaurant_id) return;
        setFailed(true);
        captureError(e, {
          where: 'restaurant.menu.setAvailability',
          itemId: item.id,
          intendedAvailable: available,
        });
        toast(t(operationalErrorKey('menuUpdate')), 'error');
        await load(item.restaurant_id);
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
                  onValueChange={available => void toggle(item, available)}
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
              <View style={{ paddingHorizontal: spacing.lg, direction }}>
                <RestockTimer name={item.name} kind="dish" restockAt={item.is_available ? null : item.restock_at}
                  expanded={timerFor === item.id} disabled={failed || busyIds.has(item.id)}
                  onExpand={() => setTimerFor(current => current === item.id ? null : item.id)}
                  onSet={minutes => void toggle(item, false, minutes)} />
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
