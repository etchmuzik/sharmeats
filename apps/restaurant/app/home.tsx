import { EditorialTitle } from '../src/components/CoastalType';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { kitchenReadyBy, kitchenStartAt, kitchenWorklist } from '@sharmeats/kitchen-queue';
import * as Notifications from 'expo-notifications';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../src/auth';
import { useToast } from '../src/components/Toast';
import { Icon } from '../src/components/Icon';
import { LEGAL_URLS, openLegal } from '../src/legal';
import { merchantAlertOrderId } from '../src/orderAlert';
import { unregisterPush } from '../src/push';
import { KitchenAlertRecovery } from '../src/components/KitchenAlertRecovery';
import { initChime, playNewOrderChime, releaseChime, setChimeMuted } from '../src/chime';
import {
  canRejectKitchenOrder,
  confirmSelfDeliveryCash,
  needsCashConfirmation,
  nextKitchenStep,
  getActiveOrders,
  getMyKitchen,
  isActive,
  isVisible,
  setRestaurantOpen,
  subscribeOrdersMulti,
  type KitchenBrand,
  type KitchenContext,
  type OrderStatus,
  type RestaurantOrder,
} from '../src/orders';
import { myUnreadMessageCount, newestUnreadThread } from '../src/messages';
import {
  canToggleOpenAll,
  permissionDeniedMessage,
} from '../src/capabilities';
import { font, radius, spacing } from '../src/theme';
import { makeStyles, useThemeColors, useThemeScheme } from '../src/themeProvider';
import { mergeOrder, reconcileKitchenQueue } from '../src/kitchenQueue';
import { ticketActions } from '../src/ticketActions';
import { useTicketActions } from '../src/useTicketActions';
import { TicketStatusRecovery } from '../src/components/TicketStatusRecovery';
import { OrderRow } from '../src/components/OrderRow';
import { KitchenHeader } from '../src/components/KitchenHeader';
import { QueueSectionHeader } from '../src/components/QueueSectionHeader';
import { notifyError, notifySuccess } from '../src/lib/haptics';
import { useLocale } from '../src/locale';
import { captureError } from '../src/lib/crash';
import { operationalErrorKey } from '../src/operationalErrors';
import { runRestaurantSignOut } from '../src/signOutFlow';

// [H-REST3] Live data shows merchants miss ~2/3 of orders into the 180s
// auto-accept timeout — a single missed chime = a late kitchen. Re-fire the
// chime on this cadence while any 'placed' order sits unacknowledged.
const CHIME_REPEAT_MS = 25_000;
// Persist the mute toggle so it survives a kiosk reload.
const MUTE_KEY = 'chime:muted';

function KeepQueueAwake() {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  return null;
}

export default function Home() {
  const focused = useIsFocused();
  const colors = useThemeColors();
  const homeStyles = useHomeStyles();
  const scheme = useThemeScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const { signOut, session } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const { toast } = useToast();
  const { direction, t } = useLocale();

  const [kitchen, setKitchen] = useState<KitchenContext | null>(null);
  const [orders, setOrders] = useState<RestaurantOrder[]>([]);
  const [now, setNow] = useState(Date.now);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [noRestaurant, setNoRestaurant] = useState(false);
  const [loadError, setLoadError] = useState(false); // [H-BIZ1] network vs no-restaurant
  const [togglingOpen, setTogglingOpen] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [unreadMsgs, setUnreadMsgs] = useState(0);
  const [muted, setMuted] = useState(false);
  // Multi-brand: which brand's tickets to show. 'all' is the default and the
  // reset target — a filter that hides a new ticket is a bug (see the
  // brand-filter reset effect below).
  const activeRead = useRef<{ changes: Map<string, RestaurantOrder> } | null>(null);
  const trackReceipt = useCallback((row: RestaurantOrder) => {
    activeRead.current?.changes.set(row.id, row);
    setOrders(current => mergeOrder(current, row));
  }, []);
  const queueIds = useMemo(() => new Set(orders.map(row => row.id)), [orders]);
  const actionStates = useTicketActions(trackReceipt, queueIds);
  const [brandFilter, setBrandFilter] = useState<'all' | string>('all');
  // Order ids whose critical-wait haptic has already fired. Owned here rather
  // than inside OrderRow because SectionList unmounts rows outside its render
  // window — a row-local ref would reset on remount and re-buzz for a ticket
  // that has merely been scrolled back into view.
  const warnedIds = useRef<Set<string>>(new Set());

  const brandIds = useMemo(
    () => (kitchen ? kitchen.brands.map((b) => b.restaurantId) : []),
    [kitchen],
  );
  const brandById = useMemo(() => {
    const map = new Map<string, KitchenBrand>();
    for (const b of kitchen?.brands ?? []) map.set(b.restaurantId, b);
    return map;
  }, [kitchen]);

  const readQueue = useCallback(async (ids: string[]) => {
    const read = { changes: new Map<string, RestaurantOrder>() };
    activeRead.current = read;
    try {
      const fetched = await getActiveOrders(ids);
      if (activeRead.current !== read) return;
      setOrders(previous => reconcileKitchenQueue(fetched, previous, ids, ticketActions.snapshot(), read.changes.values()));
      setLoadError(false);
    } catch {
      if (activeRead.current === read) setLoadError(true);
    } finally {
      if (activeRead.current === read) activeRead.current = null;
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const k = await getMyKitchen();
      // A successful call that returns no context = genuinely not linked.
      setNoRestaurant(!k);
      if (!k) {
        activeRead.current = null;
        setKitchen(null);
        setOrders([]);
        setLoadError(false);
        setLoading(false);
        return;
      }
      setKitchen(k);
      await readQueue(k.brands.map(b => b.restaurantId));
      // Badge is advisory — a count failure must not fail the queue load.
      setUnreadMsgs(await myUnreadMessageCount().catch(() => 0));
    } catch {
      // [H-BIZ1] A transient fetch failure must NOT look like "no restaurant
      // linked". Flag a retry state and keep the last-known queue in place.
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [readQueue]);

  useFocusEffect(useCallback(() => {
    const sync = () => { setNow(Date.now()); void load(); };
    sync();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') sync(); });
    return () => sub.remove();
  }, [load]));

  // [H-REST1] Preload the in-app chime; release on unmount.
  useEffect(() => {
    initChime();
    return () => releaseChime();
  }, []);

  // [H-REST3] Restore the persisted mute preference on mount so a kiosk reload
  // doesn't silently un-mute (or re-mute) the counter.
  useEffect(() => {
    AsyncStorage.getItem(MUTE_KEY)
      .then((v) => {
        const on = v === '1';
        setMuted(on);
        setChimeMuted(on);
      })
      .catch(() => {});
  }, []);

  const toggleMuted = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      setChimeMuted(next); // gates both the first chime and the repeat loop
      AsyncStorage.setItem(MUTE_KEY, next ? '1' : '0').catch(() => {});
      return next;
    });
  }, []);

  // Unread-chat badge: refresh when the screen regains focus (order screens
  // mark their thread read on open) and on a slow poll — the kiosk sits on
  // this screen and the orders Realtime channel doesn't carry message events.
  const refreshUnread = useCallback(() => {
    myUnreadMessageCount().then(setUnreadMsgs).catch(() => {});
  }, []);
  // The badge covers every order, finished ones included, so it opens the chat itself.
  const openUnread = useCallback(() => {
    newestUnreadThread()
      .then((orderId) => { if (orderId) router.push(`/order/${orderId}/chat`); else refreshUnread(); })
      .catch(() => toast(t('chat.loadError'), 'error'));
  }, [refreshUnread, router, toast, t]);
  useFocusEffect(
    useCallback(() => {
      refreshUnread();
    }, [refreshUnread]),
  );
  useEffect(() => {
    const id = setInterval(refreshUnread, 60_000);
    return () => clearInterval(id);
  }, [refreshUnread]);

  // Live order updates via Realtime once we know the brands. One channel per
  // brand (postgres_changes has no `in.()` filter); a single-brand merchant
  // gets exactly one channel, same as before.
  useEffect(() => {
    if (brandIds.length === 0) return;
    const unsub = subscribeOrdersMulti(
      brandIds,
      'home',
      (row) => {
        if (!isActive(row.status) && !needsCashConfirmation(row) && ticketActions.snapshot().has(row.id)) return;
        activeRead.current?.changes.set(row.id, row);
        setOrders(prev => {
          if (isVisible(row) && isActive(row.status) && !prev.some(ticket => ticket.id === row.id)) playNewOrderChime();
          return mergeOrder(prev, row);
        });
      },
      // [H-CUST2] Refetch the active list on (re)connect so orders placed during
      // a network drop — or before the channel joined — still appear.
      () => { void readQueue(brandIds); },
    );
    return unsub;
  }, [brandIds, readQueue]);

  useFocusEffect(useCallback(() => {
    if (!brandIds.length) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') await readQueue(brandIds);
      if (!closed) timer = setTimeout(() => void poll(), loadError ? 10_000 : 30_000);
    };
    timer = setTimeout(() => void poll(), loadError ? 10_000 : 30_000);
    const online = () => { void readQueue(brandIds); };
    if (Platform.OS === 'web') window.addEventListener('online', online);
    return () => { closed = true; clearTimeout(timer); if (Platform.OS === 'web') window.removeEventListener('online', online); };
  }, [brandIds, loadError, readQueue]));

  // A filter that hides a new ticket is a bug: if an order arrives for a brand
  // that is currently filtered out, snap back to All so it cannot be missed.
  useEffect(() => {
    if (brandFilter === 'all') return;
    if (orders.some((o) => o.status === 'placed' && o.restaurant_id !== brandFilter)) {
      setBrandFilter('all');
    }
  }, [orders, brandFilter]);

  // [H-REST3] Count of unacknowledged orders — 'placed' means the kitchen hasn't
  // accepted/rejected it yet. Keyed effect below starts/stops the repeat chime.
  const placedCount = useMemo(
    () => orders.filter((o) => o.status === 'placed').length,
    [orders],
  );

  // [H-REST3] Repeat the chime every CHIME_REPEAT_MS while ≥1 order is still
  // 'placed'. One interval only (effect re-runs when the count crosses 0↔n, not
  // on every count change beyond that gate). Cleared the moment the kitchen has
  // actioned every new order, and on unmount. Mute is honoured inside
  // playNewOrderChime, so a muted kiosk sets up no interval at all.
  const hasUnacked = placedCount > 0;
  useEffect(() => {
    if (!hasUnacked || muted) return;
    const id = setInterval(playNewOrderChime, CHIME_REPEAT_MS);
    return () => clearInterval(id);
  }, [hasUnacked, muted]);

  // Tapping an alert when the queue is already open should refresh immediately.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = Notifications.addNotificationResponseReceivedListener(response => {
      if (merchantAlertOrderId(response.notification.request.content.data)) void load();
    });
    return () => sub.remove();
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const setBusy = (id: string, on: boolean) =>
    setBusyIds((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const doAdvance = useCallback(
    async (order: RestaurantOrder, next: OrderStatus, note?: string) => {
      const outcome = await ticketActions.advance(order, next, note);
      if (outcome === 'confirmed') notifySuccess();
      else if (outcome === 'unchanged') {
        notifyError();
        toast(t(operationalErrorKey('orderUpdate')), 'error');
      } else if (outcome === 'changed') toast(t('queue.changed'), 'info');
    },
    [toast, t],
  );

  function askCash(order: RestaurantOrder) {
    Alert.alert(t('queue.recordCash'), t('queue.cashQuestion', { amount: order.total_egp, code: order.short_code }), [
      { text: t('order.cancel'), style: 'cancel' },
      { text: t('queue.cashReceived'), onPress: async () => {
        setBusy(order.id, true);
        try {
          await confirmSelfDeliveryCash(order);
          setOrders(rows => rows.filter(row => row.id !== order.id));
          notifySuccess();
        } catch (error) {
          captureError(error, { where: 'restaurant.home.cash', orderId: order.id });
          toast(t(operationalErrorKey('orderUpdate')), 'error');
          await load();
        } finally {
          setBusy(order.id, false);
        }
      } },
    ]);
  }
  // Any brand open = the kitchen is taking orders. The toggle drives ALL
  // brands at once: when the fryer dies, five storefronts must close in one
  // tap, not five. (For a single-brand merchant this is identical to before.)
  const isOpen = useMemo(
    () => (kitchen ? kitchen.brands.some((b) => b.isOpen) : false),
    [kitchen],
  );

  // Manager+ on EVERY brand this account staffs. A cloud-kitchen account can
  // hold different roles per brand, and the toggle writes all of them at once
  // (mig 136 gates restaurants.is_open on is_merchant_manager). Requiring
  // manager+ across the board keeps Promise.all from half-succeeding.
  const mayToggleOpen = useMemo(
    () => canToggleOpenAll((kitchen?.brands ?? []).map((b) => b.staffRole)),
    [kitchen],
  );

  const toggleOpen = useCallback(async () => {
    if (!kitchen || togglingOpen) return;
    if (!mayToggleOpen) {
      notifyError();
      toast(t('home.permissionDenied'), 'error');
      return;
    }
    setTogglingOpen(true);
    const next = !isOpen;
    // Optimistic: flip every brand locally.
    const prevKitchen = kitchen;
    setKitchen({
      ...kitchen,
      brands: kitchen.brands.map((b) => ({ ...b, isOpen: next })),
    });
    // [P06 Stage 3] allSettled, not all: the spec requires a VISIBLE per-brand
    // result. Promise.all failed fast — some brand writes had already landed,
    // some never ran, and the operator learned only "could not update", not
    // WHICH storefronts were still taking orders with a dead fryer.
    const targets = prevKitchen.brands.filter((b) => b.isOpen !== next);
    try {
      const results = await Promise.allSettled(
        targets.map((b) => setRestaurantOpen(b.restaurantId, next)),
      );
      const failed = results
        .map((r, i) => (r.status === 'rejected' ? { brand: targets[i], reason: r.reason } : null))
        .filter((f): f is { brand: (typeof targets)[number]; reason: unknown } => f !== null);
      if (failed.length > 0) {
        // Name every brand that did NOT flip, with the first failure's cause
        // (an RLS denial reads as "manager required", not a raw error).
        notifyError();
        for (const failure of failed) {
          captureError(failure.reason, {
            where: 'restaurant.home.toggleOpen',
            restaurantId: failure.brand.restaurantId,
            intendedOpen: next,
          });
        }
        const names = failed.map((f) => f.brand.name).join(', ');
        const permissionDenied = permissionDeniedMessage(failed[0].reason) !== null;
        const cause = permissionDenied
          ? t('home.permissionDenied')
          : t(operationalErrorKey('brandToggle'));
        toast(
          t('home.brandUpdatePartial', {
            updated: targets.length - failed.length,
            total: targets.length,
            state: next ? t('home.brandStateClosed') : t('home.brandStateOpen'),
            brands: names,
            cause,
          }),
          'error',
        );
        // The optimistic flip is wrong for the failed brands; re-sync rather
        // than guessing which writes landed.
        await load();
      }
    } finally {
      setTogglingOpen(false);
    }
  }, [kitchen, isOpen, togglingOpen, toast, load, mayToggleOpen, t]);

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    const result = await runRestaurantSignOut({ unregisterPush, signOut });
    if (!result.authSignedOut) {
      setSigningOut(false);
      captureError(result.authError, { where: 'restaurant.home.signOut' });
      toast(t('home.updateFailed'), 'error');
      return;
    }
    if (!result.pushRevoked || result.cleanupFailures.length > 0) {
      captureError(new Error('Restaurant device cleanup was incomplete'), {
        where: 'restaurant.home.signOut.cleanup',
        failures: result.cleanupFailures,
        pushRevoked: result.pushRevoked,
      });
    }
    router.replace('/signin');
  }, [signOut, signingOut, router, t, toast]);

  // The brand filter FILTERS the one list; it never replaces it with per-brand
  // tabs. A ticket in an unselected tab is an invisible ticket.
  const visibleOrders = useMemo(
    () => (brandFilter === 'all' ? orders : orders.filter((o) => o.restaurant_id === brandFilter)),
    [orders, brandFilter],
  );
  const incoming = useMemo(
    () => visibleOrders.filter((o) => o.status === 'placed'),
    [visibleOrders],
  );
  const worklist = useMemo(() => kitchenWorklist(visibleOrders, now), [visibleOrders, now]);
  const timed = worklist.active.filter(order => kitchenReadyBy(order) !== null);
  const overdue = timed.filter(order => kitchenReadyBy(order)! < now).length;
  const hasTargets = timed.length > 0;
  useEffect(() => {
    if (!hasTargets) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(clock);
  }, [hasTargets]);
  const nextStart = worklist.upcoming.length > 0 ? kitchenStartAt(worklist.upcoming[0]) : null;
  useEffect(() => {
    if (nextStart === null) return;
    // The window opens even when there is no order mutation or realtime event.
    const delay = Math.min(2_147_000_000, Math.max(1, nextStart - Date.now()));
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextStart, now]);
  const ready = useMemo(
    () => visibleOrders.filter((o) => ['ready', 'picked_up', 'out_for_delivery'].includes(o.status)),
    [visibleOrders],
  );
  const cashDue = useMemo(() => visibleOrders.filter(needsCashConfirmation), [visibleOrders]);
  const scrollHeader = height < 600 || fontScale >= 1.5;
  const queueSections = useMemo(
    () =>
      [
        { key: 'new' as const, title: t('queue.new'), accent: true, data: incoming },
        { key: 'kitchen' as const, title: t('queue.inKitchen'), accent: false, data: worklist.active },
        { key: 'held' as const, title: t('queue.held'), accent: true, data: worklist.held },
        { key: 'cash' as const, title: t('queue.cashDue'), accent: true, data: cashDue },
        { key: 'ready' as const, title: t('queue.ready'), accent: false, data: ready },
        { key: 'upcoming' as const, title: t('queue.upcoming'), accent: false, data: worklist.upcoming },
      ].filter((section) => section.data.length > 0),
    [incoming, worklist, ready, cashDue, t],
  );

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }

  // [H-BIZ1] A fetch failed (network) — retry, don't show "not linked".
  if (loadError && !kitchen) {
    return (
      <View style={[homeStyles.centeredState, { direction }]}>
        <Text style={{ fontSize: font.sizes.xl, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>
          {t('home.loadErrorTitle')}
        </Text>
        <Text style={{ color: colors.ink2, textAlign: 'center' }}>
          {t('home.loadErrorBody')}
        </Text>
        <Pressable
          onPress={() => {
            setLoading(true);
            load();
          }}
          accessibilityRole="button"
          accessibilityLabel={t('home.retryA11y')}
          style={{
            marginTop: spacing.lg,
            minHeight: 48,
            justifyContent: 'center',
            backgroundColor: colors.accent,
            borderRadius: radius.lg,
            borderCurve: 'continuous',
            paddingHorizontal: spacing.xl,
          }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{t('home.retry')}</Text>
        </Pressable>
        <Pressable onPress={handleSignOut} accessibilityRole="button" style={homeStyles.textButton}>
          <Text style={{ color: colors.ink3, fontWeight: '700' }}>{t('home.signOut')}</Text>
        </Pressable>
      </View>
    );
  }

  if (noRestaurant) {
    return (
      <View style={[homeStyles.centeredState, { direction }]}>
        <Text style={{ fontSize: font.sizes.xl, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>
          {t('home.noRestaurantTitle')}
        </Text>
        <Text style={{ color: colors.ink2, textAlign: 'center' }}>
          {t('home.noRestaurantBody')}
        </Text>
        <Pressable onPress={handleSignOut} accessibilityRole="button" style={homeStyles.textButton}>
          <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('home.signOut')}</Text>
        </Pressable>
      </View>
    );
  }

  const header = kitchen && (
    <KitchenHeader
      kitchen={kitchen}
      isOpen={isOpen}
      mayToggleOpen={mayToggleOpen}
      togglingOpen={togglingOpen}
      onToggleOpen={toggleOpen}
      muted={muted}
      onToggleMuted={toggleMuted}
      unreadMsgs={unreadMsgs}
      onOpenUnread={openUnread}
      orders={orders}
      brandFilter={brandFilter}
      onBrandFilter={setBrandFilter}
      onNavigate={(path) => router.push(path)}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction }}>
      {focused && kitchen && Platform.OS !== 'web' ? <KeepQueueAwake /> : null}
      <StatusBar style={scrollHeader && scheme === 'light' ? 'dark' : 'light'} />
      <View style={{ height: insets.top, backgroundColor: scrollHeader ? colors.bg : colors.masthead }} />
      {!scrollHeader && header}
      <SectionList
        sections={queueSections}
        keyExtractor={(item) => item.id}
        contentInsetAdjustmentBehavior="never"
        stickySectionHeadersEnabled={false}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        contentContainerStyle={{
          padding: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
          flexGrow: orders.length === 0 ? 1 : undefined,
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
        ListHeaderComponent={
          <>
            {scrollHeader && <View style={{ marginHorizontal: -spacing.lg, marginTop: -spacing.lg }}>{header}</View>}
            {loadError && kitchen && <View style={{ gap: spacing.xs }}>
              <Text accessibilityLiveRegion="polite" style={{ color: colors.ink, writingDirection: direction }}>{t('queue.stale')}</Text>
              <Pressable accessibilityRole="button" onPress={refresh} style={{ minHeight: 48, justifyContent: 'center' }}>
                <Text style={{ color: colors.accentText }}>{t('home.retry')}</Text>
              </Pressable>
            </View>}
            <View style={homeStyles.queueHeading}>
              <EditorialTitle accessibilityRole="header" style={[homeStyles.queueTitle, { writingDirection: direction }]}>
                {t('queue.title')}
              </EditorialTitle>
              {!signingOut && session && <KitchenAlertRecovery key={session.user.id} staffId={session.user.id} />}
            </View>
            {worklist.active.length > 0 && <Text style={{ color: overdue ? colors.amberText : colors.ink2, fontWeight: '700', writingDirection: direction }}>
              {t('queue.workload', { count: worklist.active.length, overdue })}
            </Text>}
          </>
        }
        renderSectionHeader={({ section }) => (
          <QueueSectionHeader title={section.title} count={section.data.length} accent={section.accent} />
        )}
        renderItem={({ item, section }) => {
          // Brand identity rides on the ticket, not the container. Only tag in
          // multi-brand kitchens — a single-brand merchant sees no chip.
          const brandTag = kitchen?.isMultiBrand
            ? brandById.get(item.restaurant_id)?.shortName
            : undefined;
          const phase = actionStates.get(item.id);
          const verifying = phase === 'checking' || phase === 'unconfirmed';
          const next = !verifying && nextKitchenStep(item, now);
          const primary = next ? { label: t(next.label), run: () => doAdvance(item, next.next) }
            : needsCashConfirmation(item) ? { label: t('queue.recordCash'), run: () => askCash(item) } : undefined;
          return (
            <View testID={'kitchen-queue-' + section.key + '-' + item.id} style={homeStyles.orderItem}>
              <OrderRow order={item} now={section.key === 'kitchen' ? now : undefined} busy={loadError || busyIds.has(item.id) || !!phase} brandTag={brandTag} muted={muted}
                warnedIds={warnedIds.current} onOpenDetail={() => router.push(`/order/${item.id}`)}
                primary={verifying ? undefined : primary}
                onAccept={!verifying && section.key === 'new' ? () => doAdvance(item, 'accepted') : undefined}
                onReject={!verifying && canRejectKitchenOrder(item.status) ? reason => doAdvance(item, 'rejected', reason) : undefined}
              />
              {verifying && <TicketStatusRecovery id={item.id} checking={phase === 'checking'} />}
            </View>
          );
        }}
        ListEmptyComponent={
          <View style={homeStyles.emptyQueue}>
            <View style={homeStyles.emptyIcon}>
              <Icon name="receipt" appearance="artwork" size={34} color={colors.accentText} accessibilityLabel={t('queue.noOrdersA11y')} />
            </View>
            <Text style={{ fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink }}>
              {t('queue.emptyTitle')}
            </Text>
            <Text style={{ fontSize: font.sizes.sm, color: colors.ink2, textAlign: 'center' }}>
              {t('queue.emptyBody')}
            </Text>
          </View>
        }
        ListFooterComponent={
          <View style={homeStyles.legal}>
            <Text
              style={{
                fontSize: font.sizes.sm,
                fontWeight: '700',
                color: colors.ink2,
                textTransform: direction === 'rtl' ? 'none' : 'uppercase',
                letterSpacing: direction === 'rtl' ? 0 : 0.6,
                marginBottom: spacing.sm,
              }}
            >
              {t('home.legal')}
            </Text>
            <Pressable
              onPress={() => openLegal(LEGAL_URLS.terms)}
              accessibilityRole="link"
              accessibilityLabel={t('home.terms')}
              style={homeStyles.legalRow}
            >
              <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600' }}>
                {t('home.terms')}
              </Text>
              <Icon name={direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
            </Pressable>
            <View style={{ height: 1, backgroundColor: colors.line }} />
            <Pressable
              onPress={() => openLegal(LEGAL_URLS.privacy)}
              accessibilityRole="link"
              accessibilityLabel={t('home.privacy')}
              style={homeStyles.legalRow}
            >
              <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600' }}>
                {t('home.privacy')}
              </Text>
              <Icon name={direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
            </Pressable>
            <View style={{ height: 1, backgroundColor: colors.line }} />
            <Pressable
              onPress={() => openLegal(LEGAL_URLS.support)}
              accessibilityRole="link"
              accessibilityLabel={t('home.support')}
              style={homeStyles.legalRow}
            >
              <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600' }}>
                {t('home.support')}
              </Text>
              <Icon name={direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
            </Pressable>
            <View style={{ height: 1, backgroundColor: colors.line }} />
            <Pressable
              onPress={() => openLegal(LEGAL_URLS.deleteAccount)}
              accessibilityRole="link"
              accessibilityLabel={t('home.deleteAccount')}
              style={homeStyles.legalRow}
            >
              <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600' }}>
                {t('home.deleteAccount')}
              </Text>
              <Icon name={direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
            </Pressable>
            <Pressable
              onPress={handleSignOut}
              accessibilityRole="button"
              accessibilityLabel={t('home.signOut')}
              style={{ marginTop: spacing.xl, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ color: colors.ink3, fontSize: font.sizes.base, fontWeight: '600' }}>
                {t('home.signOut')}
              </Text>
            </Pressable>
          </View>
        }
      />
    </View>
  );
}

const useHomeStyles = makeStyles((colors) => ({
  centeredState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
    backgroundColor: colors.bg,
    gap: spacing.md,
  },
  textButton: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  queueHeading: {
    alignSelf: 'center', width: '100%', maxWidth: 840, marginTop: spacing.sm,
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm,
  },
  queueTitle: {
    color: colors.ink, fontSize: 35, fontWeight: '800',
  },
  emptyIcon: {
    padding: spacing.lg, borderRadius: radius.xxl, backgroundColor: colors.accentSoft,
  },
  orderItem: {
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
    marginBottom: spacing.md,
  },
  emptyQueue: {
    width: '100%',
    maxWidth: 520,
    minHeight: 220,
    alignSelf: 'center',
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxxl,
  },
  legal: {
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
    marginTop: spacing.xxl,
  },
  legalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
  },
}));
