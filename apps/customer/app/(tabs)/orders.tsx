import { useTabsClearance, useTabsScroll } from '../../src/navigation/TabsScroll';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radius, shadow, type Palette } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { PurchaseNotice } from '../../src/components/PurchaseNotice';
import { KitchenBookingLink } from '../../src/components/KitchenServiceLinks';
import { orderStatusIcon } from '../../src/lib/orderStatusIcon';
import { IconLabel } from '../../src/components/IconLabel';
import { EmptyState } from '../../src/components/EmptyState';
import { db } from '../../src/data';
import type { Order, OrderStatus } from '../../src/data/types';
import { useT } from '../../src/i18n';
import { trackingCopy } from '../../src/lib/trackingCopy';
import { mealSummary } from '../../src/lib/orderExperience';
import { receiptEventTime } from '../../src/lib/orderReceipt';
import { formatEgp, formatNumber } from '../../src/lib/format';
import { tap } from '../../src/haptics';
import { useReorder } from '../../src/hooks/useReorder';
import { track } from '../../src/lib/analytics';
import { useSession } from '../../src/store/session';
import { useDirection } from '../../src/lib/direction';

const STATUS_LABEL: Record<OrderStatus, string> = {
  placed: 'status.placed',
  accepted: 'status.accepted',
  preparing: 'status.preparing',
  ready: 'status.ready',
  picked_up: 'status.out_for_delivery',
  out_for_delivery: 'status.out_for_delivery',
  delivered: 'status.delivered',
  cancelled: 'status.cancelled',
  rejected: 'status.rejected',
};

/** Status pill colors, as a function of the active palette. */
function statusColors(colors: Palette): Record<OrderStatus, string> {
  return {
    placed: colors.ink2,
    accepted: colors.sea,
    preparing: colors.sea,
    ready: colors.sea,
    picked_up: colors.accent,
    out_for_delivery: colors.accent,
    delivered: colors.green,
    cancelled: colors.red,
    rejected: colors.red,
  };
}

export default function OrdersTab() {
  const colors = useThemeColors();
  const styles = useStyles();
  const STATUS_COLOR = useMemo(() => statusColors(colors), [colors]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const onTabsScroll = useTabsScroll();
  const clearance = useTabsClearance();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const [active, setActive] = useState<Order[]>([]);
  const [past, setPast] = useState<Order[]>([]);
  const request = useRef(0);
  const [refreshing, setRefreshing] = useState(true);
  const [activeError, setActiveError] = useState(false);
  const [pastError, setPastError] = useState(false);
  const { review, checking: reordering } = useReorder('orders_tab');

  const reorder = (o: Order) => {
    track('reorder_tapped', { restaurantId: o.restaurantId });
    void review(o);
  };

  const refresh = useCallback(async () => {
    const token = ++request.current;
    setRefreshing(true);
    // Live tracking must not wait on a slow or failed history query.
    async function read(load: () => Promise<Order[]>, update: (orders: Order[]) => void, error: (value: boolean) => void) {
      try {
        const rows = await load();
        if (request.current !== token) return;
        update(rows);
        error(false);
      } catch {
        if (request.current === token) error(true);
      }
    }
    await Promise.all([
      read(() => db.orders.listActive(), setActive, setActiveError),
      read(() => db.orders.listPast(), setPast, setPastError),
    ]);
    if (request.current === token) setRefreshing(false);
  }, []);

  useFocusEffect(useCallback(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]));

  // Subscribe to active orders so the list updates as status changes.
  //
  // KEYED ON THE IDS, NOT THE ARRAY. This effect used to depend on `active`
  // itself, which is a brand-new array object every time refresh() runs — so:
  //
  //   realtime ping -> refresh() -> setActive(new array) -> identity changed
  //   -> effect tears down every subscription and re-subscribes -> ping -> ...
  //
  // That is the "orders tab keeps refreshing in a loop" report. It needs an
  // active order to bite, and it gets much worse when the order's row is being
  // updated frequently — which is exactly what the dispatch offer/expiry cycle
  // does. Two bugs feeding each other.
  //
  // The set of ids is what the subscriptions actually depend on, and a joined
  // string compares by value, so the effect now re-runs only when an order
  // genuinely enters or leaves the active list.
  const activeIds = useMemo(() => active.map((o) => o.id).join(','), [active]);

  useEffect(() => {
    const ids = activeIds ? activeIds.split(',') : [];
    const unsubs = ids.map((id) =>
      db.orders.subscribe(
        id,
        () => {
          refresh();
        },
        'orders-list',
      ),
    );
    return () => unsubs.forEach((fn) => fn());
  }, [activeIds, refresh]);

  // A delivered order can briefly be in both snapshots. A terminal result wins.
  const completed = new Set(past.map(order => order.id));
  const current = active.filter(order => !completed.has(order.id));
  const data = [
    ...(current.length > 0 ? [{ kind: 'header' as const, title: t('orders.titleActive') }] : []),
    ...current.map((o) => ({ kind: 'order' as const, order: o })),
    ...(past.length > 0 ? [{ kind: 'header' as const, title: t('orders.titlePast') }] : []),
    ...past.map((o) => ({ kind: 'order' as const, order: o })),
  ];

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.top, { paddingTop: insets.top + 14 }]}>
        <Text style={[styles.title, dir.text]}>{t('tabs.orders')}</Text>
      </View>

      <FlatList
        onScroll={onTabsScroll} scrollEventThrottle={32}
        ListHeaderComponent={<>
          {(activeError || pastError) && <View style={styles.card} accessibilityRole="alert">
            {activeError && <Text style={[styles.meta, dir.text]}>{t('orders.activeFailed')}</Text>}
            {pastError && <Text style={[styles.meta, dir.text]}>{t('orders.pastFailed')}</Text>}
            <Pressable accessibilityRole="button" onPress={refresh} disabled={refreshing}
              style={{ minHeight: 44, justifyContent: 'center' }}>
              <IconLabel icon="refresh" style={styles.reorderText}>{t('common.retry')}</IconLabel>
            </Pressable>
          </View>}
          <KitchenBookingLink />
        </>}
        data={data}
        keyExtractor={(it, i) => (it.kind === 'order' ? it.order.id : `h-${i}`)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Math.max(120 + insets.bottom, clearance), gap: 10 }}
        renderItem={({ item }) => {
          if (item.kind === 'header') {
            return <Text style={[styles.sectionH, dir.text]}>{item.title}</Text>;
          }
          const o = item.order;
          const isPast = o.status === 'delivered' || o.status === 'cancelled' || o.status === 'rejected';
          const meal = mealSummary(o.items, locale);
          return (
            <View style={styles.card}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  tap();
                  router.push(`/order/${o.id}` as never);
                }}
                style={({ pressed }) => [pressed && { opacity: 0.9 }]}>
                <View style={[styles.cardTop, dir.row]}>
                  <Text style={[styles.r, dir.text]}>{o.restaurantName}</Text>
                  <View style={[styles.statusPill, { backgroundColor: STATUS_COLOR[o.status] + '22' }]}>
                    <IconLabel icon={orderStatusIcon[o.status]} size={18} style={[styles.statusText, { color: STATUS_COLOR[o.status] }]}>
                      {trackingCopy(t, o.verticalId, o.restaurantId)(STATUS_LABEL[o.status])}
                    </IconLabel>
                  </View>
                </View>
                <PurchaseNotice variant="badge" restaurantId={o.restaurantId} />
                <Text style={[styles.meta, dir.text]}>{receiptEventTime(o.placedAt, locale)} · #{o.shortCode}</Text>
                {!!meal.names && <Text style={[styles.meta, dir.text]} numberOfLines={2}>
                  {meal.count === 1 ? t('orders.oneItem') : t('orders.itemsCount', { n: formatNumber(meal.count, locale) })} · {meal.names}
                </Text>}
                <Text style={[styles.tot, dir.text]}>{formatEgp(o.totalEgp, locale)}</Text>
              </Pressable>
              {isPast && (
                <View style={[styles.bottomRow, dir.row]}>
                  <Pressable
                    onPress={() => reorder(o)}
                    // Disabled while the menu is being revalidated so a second
                    // tap cannot load the cart twice.
                    disabled={reordering !== null}
                    hitSlop={6}
                    accessibilityRole="button"
                    testID={`reorder-${o.id}`}
                    accessibilityLabel={`${t('orders.reorder')} · #${o.shortCode}`}
                    style={[styles.reorderBtn, reordering === o.id && styles.reorderBtnBusy]}>
                    <IconLabel icon="refresh" style={styles.reorderText}>
                      {reordering === o.id ? t('orders.reorderChecking') : t('orders.reorder')}
                    </IconLabel>
                  </Pressable>
                </View>
              )}
            </View>
          );
        }}
        ListEmptyComponent={refreshing ? <ActivityIndicator color={colors.accent} accessibilityLabel={t('common.loading')} /> :
          activeError || pastError ? null : <EmptyState
            icon="orderReceipt"
            title={t('empty.orders.title')}
            body={t('empty.orders.body')}
            cta={{ label: t('empty.orders.cta'), onPress: () => router.push('/(tabs)/browse') }}
          />
        }
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  top: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  title: { fontSize: 32, fontWeight: font.weights.extrabold, letterSpacing: -0.8, color: colors.ink },
  sectionH: {
    fontSize: font.sizes.xs,
    fontWeight: font.weights.bold,
    color: colors.ink2,
    letterSpacing: 1,
    textTransform: 'uppercase',
    paddingTop: 18,
    paddingBottom: 4,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    padding: 14,
    ...shadow.soft,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  r: { fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: colors.ink, flex: 1 },
  meta: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 4 },
  tot: { fontSize: font.sizes['4xl'], fontWeight: font.weights.extrabold, color: colors.ink, marginTop: 8 },
  bottomRow: { marginTop: 8, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' },
  reorderBtn: {
    minHeight: 44, justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: colors.accentSoft,
    borderRadius: radius.pill,
  },
  reorderBtnBusy: { opacity: 0.6 },
  reorderText: { color: colors.accentText, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  statusPill: { maxWidth: '46%', paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  statusText: { fontSize: font.sizes.xs, fontWeight: font.weights.bold, letterSpacing: 0.4, textTransform: 'uppercase' },
}));
