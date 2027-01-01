import { PurchaseNotice } from '../../src/components/PurchaseNotice';
import { isIndependentPurchase } from '../../src/lib/independentPurchase';
import { orderStatusIcon } from '../../src/lib/orderStatusIcon';
import { IconLabel } from '../../src/components/IconLabel';
import { receiptShowsItemDecision } from '../../src/data/orderItemRecovery';
import { useOrderAlert } from '../../src/components/OrderAlert';
import type { OrderRecoveryStage, OrderSyncStatus } from '../../src/data/types';
import { receiptDeliveryTiming, terminalReceipt, receiptEventTime, receiptAmounts, receiptLineTotal, receiptPaymentLabel } from '../../src/lib/orderReceipt';
import { deliveryClock, lastStageAt, orderPaymentKey } from '../../src/lib/orderExperience';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Image, Linking, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import MapView, { Marker } from '../../src/components/DeliveryMap';
import { BackButton } from '../../src/components/BackButton';
import { HandoffContactCard } from '../../src/components/HandoffContactCard';
import { KitchenRequestCard } from '../../src/components/KitchenRequestCard';
import { GlassSurface } from '../../src/components/GlassSurface';
import { Icon } from '../../src/components/Icon';
import { shareUrlFor } from '../../src/lib/shareLink';
import { OrderCelebration, shouldCelebrate } from '../../src/components/OrderCelebration';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { useT } from '../../src/i18n';
import { trackingCopy } from '../../src/lib/trackingCopy';
import { useDirection } from '../../src/lib/direction';
import { db, isBackendLive } from '../../src/data';
import { SavedOrdersCapError } from '../../src/data/repositories/savedOrders';
import type { Order, OrderStatus, Restaurant } from '../../src/data/types';
import { formatEgp, formatNumber } from '../../src/lib/format';
import { cairoTime } from '../../src/lib/openHours';
import { timestampMs } from '../../src/lib/timestampMs';
import { tap, success } from '../../src/haptics';
import { track } from '../../src/lib/analytics';
import { PushPrimer } from '../../src/components/PushPrimer';
import { getPermissionDecision, requestPushPermission } from '../../src/lib/push';
import { shouldShowPrimer, permissionAnalytics } from '../../src/lib/pushPermission';
import { useSession } from '../../src/store/session';
import { ScreenErrorBoundary } from '../../src/components/ScreenErrorBoundary';
import { SHARM_CENTER, type LatLng } from '../../src/components/MapPinPicker';
import {
  CAMERA_REFIT_THRESHOLD_M,
  isDriverLocationStale,
  metersBetween,
  vehicleIconName,
} from '../../src/lib/tracking';
import { slaCreditEgp } from '../../src/lib/slaCredit';
import { dialerUrl, normalizeDialString } from '../../src/lib/dial';

// Expo Router renders this instead of crashing if anything throws while the
// tracking screen renders — the user gets a retry screen and we report the error.
export { ScreenErrorBoundary as ErrorBoundary };

const STEPS: { key: OrderStatus; tKey: string }[] = [
  { key: 'placed', tKey: 'order.statusPlaced' },
  { key: 'accepted', tKey: 'order.statusAccepted' },
  { key: 'preparing', tKey: 'order.statusPreparing' },
  { key: 'ready', tKey: 'order.statusReady' },
  { key: 'out_for_delivery', tKey: 'order.statusOnTheWay' },
  { key: 'delivered', tKey: 'order.statusDelivered' },
];

// Guard: orders placed before mig 055 snapshot their modifier choices WITHOUT
// optionId, so saving one as a preset would silently drop every add-on and
// later reorder a cheaper, wrong order. The reorder hook applies the same check before rebuilding a basket.
function hasUnresolvableMods(items: { modifierChoices?: { optionId?: string }[] }[]): boolean {
  return items.some((it) => (it.modifierChoices ?? []).some((c) => !c.optionId));
}

const recoveryMessage = {
  restaurant_confirmation: 'order.restaurantRecovery',
  kitchen_progress: 'order.kitchenProgressRecovery',
  driver_assignment: 'order.dispatchRecovery',
} as const satisfies Record<OrderRecoveryStage, string>;

export default function OrderTracking() {
  const colors = useThemeColors();
  const styles = useStyles();
  const { id, celebrate } = useLocalSearchParams<{ id: string; celebrate?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const showAlert = useOrderAlert();
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const [order, setOrder] = useState<Order | null>(null);
  const independent = isIndependentPurchase(order?.restaurantId);
  const t = trackingCopy(useT(), order?.verticalId, order?.restaurantId);
  // 'loading' until the first fetch resolves; 'not-found' when the order is not
  // visible to this session (signed-out, guest, or a different account — RLS
  // returns null); 'error' on a transient fetch failure (offer retry). Without
  // this the screen showed a permanent spinner for both, most easily hit by
  // tapping an order push after signing out.
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const receiptRoute = useRef<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<OrderSyncStatus>('live');
  const [recovery, setRecovery] = useState<OrderRecoveryStage | null>(null);
  const [showCelebration, setShowCelebration] = useState(shouldCelebrate(celebrate));
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [driverLoc, setDriverLoc] = useState<{ lat: number; lng: number; at: number } | null>(null);
  // Follow-my-order link. `null` = not shared; a token = live. The token is the
  // only secret involved, so it is never logged or shown in full to the user —
  // it goes straight into the share sheet.
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveDone, setSaveDone] = useState(false);
  const [saveDismissed, setSaveDismissed] = useState(false);
  const [saving, setSaving] = useState(false);
  const mapRef = useRef<MapView | null>(null);
  // Camera-fit discipline: remember where we last fitted and whether the user
  // has taken manual control of the map, so live GPS pings (~5s apart, jitter
  // included) don't re-animate the camera on every update.
  const lastFitRef = useRef<{ lat: number; lng: number } | null>(null);
  const userPannedRef = useRef(false);

  const copyShortCode = async (code: string) => {
    await Clipboard.setStringAsync(code);
    success();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let hasNewerResult = false;
    if (receiptRoute.current !== id) {
      receiptRoute.current = id;
      setShowHistory(false);
      setSaveName('');
      setSaveDone(false);
      setSaveDismissed(false);
      setOrder(null);
      setLoadState('loading');
      setSyncStatus('live');
    }
    db.orders
      .get(id)
      .then((o) => {
        if (cancelled || hasNewerResult) return;
        if (o) {
          setOrder(o);
          setLoadState('ready');
        } else {
          setOrder(null);
          setLoadState('not-found');
        }
      })
      .catch(() => {
        if (cancelled || hasNewerResult) return;
        setLoadState('error');
        setSyncStatus('offline');
      });
    const unsub = db.orders.subscribe(
      id,
      (o) => {
        if (cancelled) return;
        hasNewerResult = true;
        setOrder(o);
        setLoadState('ready');
      },
      'tracking',
      (status) => {
        if (cancelled) return;
        setSyncStatus(status);
        if (status === 'unavailable') {
          hasNewerResult = true;
          setOrder(null);
          setLoadState('not-found');
        }
      },
    );
    // 10s granularity is plenty: the countdown renders whole minutes and the
    // stale-fix threshold is 45s. A 1s tick re-rendered the screen every second.
    const tick = setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      cancelled = true;
      unsub();
      clearInterval(tick);
    };
  }, [id, reloadKey]);

  const activeStatus = order?.id === id ? order.status : undefined;
  useEffect(() => {
    setRecovery(null);
    if (!id || !activeStatus || !['placed', 'accepted', 'preparing', 'ready'].includes(activeStatus)) return;
    let closed = false;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const stage = await db.orders.getRecovery(id);
        if (!closed) setRecovery(stage);
      } catch {
        // Retain the last confirmed case until a successful check clears it.
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => { closed = true; clearInterval(timer); };
  }, [id, activeStatus]);
  // An open tracker might have missed a push or a Realtime event while the
  // phone slept. Re-read the authorized order on foreground.
  useEffect(() => {
    const resume = AppState.addEventListener('change', (state) => {
      if (state === 'active') setReloadKey((key) => key + 1);
    });
    return () => resume.remove();
  }, []);

  // Pre-fill the save-preset name once the order loads and is delivered.
  useEffect(() => {
    if (order?.status === 'delivered' && !saveName) {
      setSaveName(t('order.saveOrderDefaultName', { restaurant: order.restaurantName }));
    }
  }, [order?.status, order?.restaurantName]);

  // Contextual push primer (package 03 slice B). THIS is the value moment: the
  // customer has just placed an order and wants to know when it arrives, so
  // the ask is self-explanatory. Asking at app start -- as this app used to --
  // spends iOS's one-shot dialog on someone who has not seen a restaurant yet.
  const [primerVisible, setPrimerVisible] = useState(false);
  const primerAsked = useSession((s) => s.pushPrimerAsked);
  const markPrimerAsked = useSession((s) => s.markPushPrimerAsked);

  useEffect(() => {
    // Only for a LIVE order: a delivered/cancelled one is not a moment where
    // "tell me when it arrives" means anything.
    if (!order || terminalReceipt(order)) return;
    if (primerAsked) return;
    let cancelled = false;
    void (async () => {
      const decision = await getPermissionDecision();
      if (cancelled) return;
      if (!shouldShowPrimer(decision, primerAsked)) return;
      setPrimerVisible(true);
      track('push_permission', permissionAnalytics('first_order', 'primer_shown'));
    })();
    return () => {
      cancelled = true;
    };
  }, [order?.status, primerAsked]);

  // order_delivered closes the funnel (package 01 §4). This screen polls and
  // re-renders repeatedly while an order is live, so a bare track() here would
  // fire on every tick. The ref makes it idempotent per order per mount, which
  // is what "delivery tracking is idempotent per order/device" requires.
  const deliveredTracked = useRef<string | null>(null);
  useEffect(() => {
    if (order?.status !== 'delivered' || !order?.id) return;
    if (deliveredTracked.current === order.id) return;
    deliveredTracked.current = order.id;
    track('order_delivered', { order_id: order.id, restaurantId: order.restaurantId });
  }, [order?.status, order?.id, order?.restaurantId]);

  // Fetch the restaurant once we know which one, to show its contact card
  // (phone/address) HERE — contact info is gated behind a placed order, not
  // exposed while browsing. Best-effort: a failure just hides the card.
  useEffect(() => {
    setRestaurant(null);
    if (!order?.restaurantId || independent) return;
    let active = true;
    db.restaurants.get(order.restaurantId)
      .then(venue => { if (active) setRestaurant(venue); })
      .catch(() => {});
    return () => { active = false; };
  }, [order?.restaurantId, independent]);

  // Live driver GPS — subscribe only while the order is actually moving
  // (picked up / out for delivery). Cleans up when status changes or unmounts.
  const trackingDriver =
    order?.status === 'out_for_delivery' || order?.status === 'picked_up';
  useEffect(() => {
    if (!id || !trackingDriver) {
      setDriverLoc(null);
      // Fresh tracking session next time: allow one initial camera fit and
      // return auto-follow to the map until the user pans again.
      lastFitRef.current = null;
      userPannedRef.current = false;
      return;
    }
    const unsub = db.orders.subscribeDriverLocation(id, (loc) =>
      setDriverLoc({ lat: loc.lat, lng: loc.lng, at: loc.at }),
    );
    return () => unsub();
  }, [id, trackingDriver]);

  // Computed here (before the `!order` early return) because the camera
  // auto-fit effect below is an unconditional hook and needs these values;
  // optional chaining covers the case where `order` hasn't loaded yet.
  const destination: LatLng = {
    lat: order?.addressSnapshot.lat ?? SHARM_CENTER.lat,
    lng: order?.addressSnapshot.lng ?? SHARM_CENTER.lng,
  };

  // Keep both the driver and the destination pin in view as the driver moves.
  // Discipline (the "map keeps auto-scrolling" fix): broadcasts land ~every 5s
  // whether or not the driver moved, and the old effect keyed on driverLoc's
  // OBJECT identity — so the camera re-ran an animated fit on every ping.
  // Now we fit only on the first fix and again once the driver has actually
  // moved ≥ CAMERA_REFIT_THRESHOLD_M, and never after the user pans manually.
  useEffect(() => {
    if (!driverLoc || !mapRef.current) return;
    if (userPannedRef.current) return;
    if (
      lastFitRef.current &&
      metersBetween(lastFitRef.current, driverLoc) < CAMERA_REFIT_THRESHOLD_M
    ) {
      return;
    }
    lastFitRef.current = { lat: driverLoc.lat, lng: driverLoc.lng };
    mapRef.current.fitToCoordinates(
      [
        { latitude: driverLoc.lat, longitude: driverLoc.lng },
        { latitude: destination.lat, longitude: destination.lng },
      ],
      { edgePadding: { top: 60, right: 60, bottom: 60, left: 60 }, animated: true },
    );
  }, [driverLoc?.lat, driverLoc?.lng, destination.lat, destination.lng]);

  // ---------------------------------------------------------------------------
  // EVERY HOOK MUST BE ABOVE THE `if (!order)` GUARD BELOW.
  //
  // These three (the share effect and the two share callbacks) originally sat
  // AFTER that early return, which crashed the screen the moment an order
  // finished loading:
  //
  //   Error: Rendered more hooks than during the previous render.
  //
  // The first render has no order yet, so the guard returns and React records
  // N hooks. The order arrives, the guard no longer fires, and suddenly N+3
  // hooks run — which is exactly the invariant React refuses. It reproduced on
  // every single order placement, because that screen is always mounted with a
  // null order and then filled in.
  //
  // Nothing below this line may call a hook. Read the guard as the boundary.
  // ---------------------------------------------------------------------------

  // Reflect an existing share so the card renders "Stop sharing" rather than
  // offering to create a second link.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    db.orders
      .getShareToken(id)
      .then((tok) => {
        if (!cancelled) setShareToken(tok);
      })
      .catch(() => {
        // Not knowing is the same as not sharing for rendering purposes; the
        // mint call below is idempotent, so an optimistic "Share" is harmless.
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const openShareSheet = useCallback(async () => {
    if (!id || sharing) return;
    setSharing(true);
    try {
      const token = await db.orders.createShare(id);
      setShareToken(token);
      await Share.share({ message: t('order.shareMessage', { url: shareUrlFor(token) }) });
      track('order_share_created', {});
    } catch {
      showAlert(t('order.shareTitle'), t('order.shareFailed'));
    } finally {
      setSharing(false);
    }
  }, [id, sharing, t, showAlert]);

  const stopSharing = useCallback(async () => {
    if (!id || sharing) return;
    setSharing(true);
    try {
      await db.orders.revokeShare(id);
      setShareToken(null);
      track('order_share_revoked', {});
    } catch {
      showAlert(t('order.shareTitle'), t('order.shareFailed'));
    } finally {
      setSharing(false);
    }
  }, [id, sharing, t, showAlert]);

  // ---- Hooks end here. Everything below runs only with a loaded order. ------
  if (!order || order.id !== id) {
    // Not accessible to this session (signed-out / guest / other account), or a
    // transient failure. Give the customer a way out instead of a dead spinner.
    if (loadState === 'not-found' || loadState === 'error') {
      const isError = loadState === 'error';
      return (
        <View style={[styles.loading, { paddingHorizontal: 32, gap: 16 }]}>
          <ThemedStatusBar />
          <Text style={{ color: colors.ink, fontSize: 17, fontWeight: '700', textAlign: 'center' }}>
            {t(isError ? 'order.loadErrorTitle' : 'order.notFoundTitle')}
          </Text>
          <Text style={{ color: colors.ink3, textAlign: 'center' }}>
            {t(isError ? 'order.loadErrorBody' : 'order.notFoundBody')}
          </Text>
          {isError ? (
            <Pressable
              onPress={() => {
                setLoadState('loading');
                setReloadKey((k) => k + 1);
              }}
              style={{ paddingVertical: 12, paddingHorizontal: 24 }}
              accessibilityRole="button"
              accessibilityLabel={t('common.retry')}>
              <IconLabel icon="refresh" style={{ color: colors.accent, fontWeight: '700' }}>{t('common.retry')}</IconLabel>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => router.replace('/(tabs)/orders')}
              style={{ paddingVertical: 12, paddingHorizontal: 24 }}
              accessibilityRole="button"
              accessibilityLabel={t('order.backToOrders')}>
              <IconLabel icon="orderReceipt" style={{ color: colors.accent, fontWeight: '700' }}>{t('order.backToOrders')}</IconLabel>
            </Pressable>
          )}
        </View>
      );
    }
    return (
      <View style={styles.loading}>
        <ThemedStatusBar />
        <Text style={{ color: colors.ink3 }}>{t('common.loading')}</Text>
      </View>
    );
  }

  // `picked_up` is a real lifecycle state (driver has the food, en route) but the
  // customer-facing timeline collapses it into "on the way", exactly as the orders
  // list does (orders.tsx). Without this, findIndex('picked_up') returns -1 and the
  // whole progress bar resets to pending mid-delivery.
  const displayStatus = order.status === 'picked_up' ? 'out_for_delivery' : order.status;
  const stepIndex = STEPS.findIndex((s) => s.key === displayStatus);

  const clock = deliveryClock(order, now);
  const lastAt = lastStageAt(order);
  const paymentKey = orderPaymentKey(order);
  const reviewLabel = order.ratingFood || order.ratingDelivery ? t('review.edit') : t('order.rateOrder');
  // What the engine actually credits (mig 062): 10% of SUBTOTAL, floored, 100 cap.
  const lateCreditEgp = slaCreditEgp(order.subtotalEgp);
  const timing = receiptDeliveryTiming(order, locale);
  const isCancelled = order.status === 'cancelled' || order.status === 'rejected';
  const terminal = terminalReceipt(order);
  // Customers may only cancel before the restaurant accepts; once a card order
  // is paid, cancellation implies a refund flow we don't have yet — hide it.
  const canCancel = order.status === 'placed' && order.paymentStatus !== 'paid';
  const driverIsStale = driverLoc ? isDriverLocationStale(driverLoc.at, now) : false;
  const riderPhone = normalizeDialString(order.rider?.phone);
  const restaurantDialUrl = dialerUrl(restaurant?.phone);

  const confirmCancel = () => {
    tap();
    showAlert(t('order.cancelConfirmTitle'), t('order.cancelConfirmBody'), [
      { text: t('order.cancelKeep'), style: 'cancel' },
      {
        text: t('order.cancelConfirmYes'),
        style: 'destructive',
        onPress: async () => {
          setCancelling(true);
          try {
            await db.orders.cancel(order.id);
            track('order_cancelled', { orderId: order.id, total: order.totalEgp });
            const fresh = await db.orders.get(order.id);
            if (fresh) setOrder(fresh);
          } catch {
            showAlert(t('order.cancelFailed'));
          } finally {
            setCancelling(false);
          }
        },
      },
    ]);
  };

  const orderSummary = (
    <View style={styles.summary}>
      <Text style={[styles.summaryTitle, dir.text]}>{order.restaurantName}</Text>
      <PurchaseNotice variant="receipt" restaurantId={order.restaurantId} />
      {order.items.map((it) => (
        <View key={it.lineId} testID={`receipt-line-${it.lineId}`} style={[styles.summaryLine, dir.row]}>
          <Text style={styles.summaryQ}>{formatNumber(it.quantity, locale)}×</Text>
          <View style={{ flex: 1 }}>
            <Text style={[styles.summaryItem, dir.text]}>{it.name}</Text>
            {(it.modifierChoices ?? []).map((c, index) => (
              <Text key={c.optionId || index} style={[styles.summarySub, dir.text]}>
                {c.modifierName && `${c.modifierName} · `}{c.optionName}
                {c.priceDeltaEgp !== 0 && ` (${c.priceDeltaEgp > 0 ? '+' : ''}${formatEgp(c.priceDeltaEgp, locale)})`}
              </Text>
            ))}
            {!!it.notes && <Text style={[styles.summarySub, dir.text]}>{it.notes}</Text>}
          </View>
          <Text style={styles.summaryFeeVal}>{formatEgp(receiptLineTotal(it), locale)}</Text>
        </View>
      ))}
      {receiptAmounts(order).map(row => (
        <View key={row.key} style={[styles.summaryFeeRow, dir.row]}>
          <Text style={[styles.summaryFeeLabel, dir.text]}>{t(row.key, { code: order.promoCode ?? '' })}</Text>
          <Text style={styles.summaryFeeVal}>{formatEgp(row.amount, locale)}</Text>
        </View>
      ))}
      <View style={[styles.summaryTotal, dir.row]}>
        <Text style={{ fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink }}>
          {t('checkout.total')}
        </Text>
        <Text style={{ fontSize: font.sizes['2xl'], fontWeight: font.weights.extrabold, color: colors.ink }}>
          {formatEgp(order.totalEgp, locale)}
        </Text>
      </View>
      <Text style={[styles.summarySub, dir.text]}>
        {t(paymentKey)} ·{' '}
        {receiptPaymentLabel(order, t)}
      </Text>
    </View>
  );

  return (
    <View testID="order-tracking-screen" style={{ flex: 1 }}>
      <ThemedStatusBar />

      {terminal ? (
        <View style={[dir.row, { paddingHorizontal: 16, paddingTop: insets.top + 8 }]}>
          <BackButton onPress={() => router.replace('/(tabs)/orders')} />
        </View>
      ) : (
        <View style={styles.map}>
          <MapView
            ref={mapRef}
            style={StyleSheet.absoluteFill}
            onPanDrag={() => {
              // The user took control — stop auto-fitting so the camera never
              // fights their fingers for the rest of this tracking session.
              userPannedRef.current = true;
            }}
            initialRegion={{
              latitude: destination.lat,
              longitude: destination.lng,
              latitudeDelta: 0.04,
              longitudeDelta: 0.04,
            }}>
            {order.addressSnapshot.lat != null && order.addressSnapshot.lng != null && (
            <Marker
              coordinate={{ latitude: destination.lat, longitude: destination.lng }}
              anchor={{ x: 0.5, y: 0.5 }}>
              <View style={styles.destMarker}>
                <Icon
                  name="location"
                  size={24}
                  accessibilityLabel={t('order.deliveryLocation')}
                />
              </View>
            </Marker>
            )}
            {driverLoc && order.rider && (
              <Marker
                coordinate={{ latitude: driverLoc.lat, longitude: driverLoc.lng }}
                anchor={{ x: 0.5, y: 0.5 }}>
                <View style={[styles.riderMarker, driverIsStale && styles.riderMarkerStale]}>
                  <Icon
                    name={vehicleIconName(order.rider.vehicle)}
                    size={18}
                    color={colors.onAccent}
                    accessibilityLabel={t('order.driverLocation')}
                  />
                </View>
              </Marker>
            )}
          </MapView>
          {driverLoc && (
            <GlassSurface tone="light" style={[styles.liveBadge, dir.row]}>
              <View style={[styles.liveDot, driverIsStale && { backgroundColor: colors.amber }]} />
              <Text style={styles.liveText}>
                {driverIsStale ? t('order.trackingReconnecting') : t('order.live')}
              </Text>
            </GlassSurface>
          )}
          <View style={[styles.mapNav, { top: insets.top + 6 }]}>
            <BackButton tint="light" material="glass" onPress={() => router.replace('/(tabs)/orders')} />
          </View>
        </View>
      )}

      <ScrollView
        style={[styles.sheet, terminal && { marginTop: 10 }]}
        contentContainerStyle={{ padding: 20, paddingBottom: 60 + insets.bottom }}>
        {isBackendLive && ['accepted','preparing','ready','picked_up','out_for_delivery'].includes(order.status) && (
          <HandoffContactCard key={order.id} orderId={order.id} restaurantId={order.restaurantId} address={order.addressSnapshot} verticalId={order.verticalId} />
        )}
        {['placed','accepted','preparing','ready','cancelled','rejected'].includes(order.status) && (
          <KitchenRequestCard key={order.id} order={order} now={now} onChanged={decision => {
            if (!receiptShowsItemDecision(order, decision)) setReloadKey(value => value + 1);
          }} />
        )}
        {recovery && (
          <View style={{ gap: 8, paddingBottom: 16 }}>
            <Text accessibilityLiveRegion="polite" style={[dir.text, { color: colors.ink }]}>
              {t(recoveryMessage[recovery])}
            </Text>
          </View>
        )}
        {(syncStatus === 'offline' || syncStatus === 'polling') && (
          <Text accessibilityLiveRegion="polite" style={[dir.text, { color: colors.ink2, marginBottom: 12 }]}>
            {t(syncStatus === 'offline' ? 'order.statusOffline' : 'order.statusPolling')}
          </Text>
        )}
        {!terminal && <View style={styles.grabber} />}

        <View style={[styles.etaRow, dir.row]}>
          <View style={{ flex: 1 }}>
            {terminal ? (
              <View testID="order-terminal-heading">
                <View style={[styles.receiptHeading, dir.row]}>
                  <Icon name="orderReceipt" size={24} />
                  <Text style={[styles.etaLbl, dir.text]}>{t('order.receiptHeading')}</Text>
                </View>
                <Text accessibilityRole="header" style={[styles.etaBig, isCancelled && { color: colors.red }, dir.text]}>
                  {t(terminal.key)}
                </Text>
              </View>
            ) : clock.overdue ? (
              <Text accessibilityLiveRegion="polite" style={[styles.late, dir.text]}>{t('order.overdue')}</Text>
            ) : order.scheduledFor ? (
              <>
                <Text style={[styles.etaLbl, dir.text]}>{t('order.scheduledFor')}</Text>
                <Text style={[styles.late, dir.text]}>
                  {timing.arrival}
                </Text>
              </>
            ) : (
              <>
                <Text style={[styles.etaLbl, dir.text]}>{t('order.arriving')}</Text>
                <Text style={[styles.etaBig, dir.text]}>
                  {formatNumber(clock.minutes, locale)}{' '}<Text style={styles.etaMin}>{t('order.min')}</Text>
                </Text>
              </>
            )}
          </View>
          <View style={{ maxWidth: '46%', alignItems: dir.isRtl ? 'flex-start' : 'flex-end' }}>
            {!terminal && !clock.overdue && timing.creditDeadline && (
              <View style={styles.slaChip}>
                <Text style={styles.slaText}>{t('order.slaChip')}</Text>
              </View>
            )}
            <Pressable
              onPress={() => copyShortCode(order.shortCode)}
              hitSlop={14}
              accessibilityRole="button"
              accessibilityLabel={`${t('order.copy')} ${order.shortCode}`}>
              <IconLabel icon={copied ? 'check' : 'copy'} style={[styles.orderRef, dir.text]}>
                #{order.shortCode}{' '}
                <Text style={{ color: copied ? colors.green : colors.sea, fontWeight: '700' }}>
                  {copied ? t('order.copied') : t('order.copy')}
                </Text>
              </IconLabel>
            </Pressable>
          </View>
        </View>

        {!terminal && (
          <Text style={[styles.slaLine, dir.text]} accessibilityLiveRegion="polite">
            {lastAt === undefined ? t(`status.${order.status}`) : t('order.lastConfirmed', {
              status: t(`status.${order.status}`), time: cairoTime(lastAt, locale, true),
            })}
          </Text>
        )}
        {terminal?.at !== undefined && (
          <Text testID="order-receipt-event-time" style={[styles.slaLine, dir.text]}>{receiptEventTime(terminal.at, locale)}</Text>
        )}
        {!terminal && timing.creditDeadline && (
          <Text testID="order-active-promise" style={[styles.slaLine, dir.text]}>
            {t('order.slaLine', {
              time: timing.arrival,
              latest: timing.creditDeadline,
              credit: formatEgp(lateCreditEgp, locale),
            })}
          </Text>
        )}

        {/* Cancelled / rejected terminal state replaces the step timeline. */}
        {isCancelled && (
          <View style={styles.cancelledCard}>
            <IconLabel icon={orderStatusIcon[order.status]} style={styles.cancelledTitle}>{t('order.cancelledTitle')}</IconLabel>
            <Text style={[styles.cancelledBody, dir.text]}>
              {t(order.status === 'rejected' ? 'order.declineReason' : 'order.cancelReason')}
            </Text>
            <Text testID="order-cancelled-payment" style={[styles.cancelledBody, dir.text]}>{t(paymentKey)}</Text>
          </View>
        )}

        <Pressable
          onPress={() => {
            tap();
            router.push({ pathname: '/help', params: { orderId: order.id, orderCode: order.shortCode } });
          }}
          accessibilityRole="button"
          accessibilityLabel={t('order.getHelp')}
          style={styles.helpLink}>
          <IconLabel icon="help" style={styles.helpLinkText}>{t('order.getHelp')}</IconLabel>
        </Pressable>

        {order.status === 'delivered' && (
          <Pressable
            onPress={() => router.push(`/order/${order.id}/review`)}
            accessibilityRole="button"
            accessibilityLabel={reviewLabel}
            style={styles.reviewBtn}>
            <IconLabel icon="rating" style={styles.reviewBtnText}>{reviewLabel}</IconLabel>
          </Pressable>
        )}

        {terminal && orderSummary}
        {order.status === 'delivered' && (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showHistory }}
            onPress={() => setShowHistory(open => !open)} style={styles.helpLink}>
            <IconLabel icon="history" style={styles.helpLinkText}>{t('order.tracking')}</IconLabel>
          </Pressable>
        )}
        {/* Timeline */}
        {(!terminal || (order.status === 'delivered' && showHistory)) && (
        <View style={styles.timeline}>
          {STEPS.map((s, i) => {
            const status = i < stepIndex ? 'done' : i === stepIndex ? 'now' : 'pending';
            const histEntry = order.history.find((h) => h.status === s.key) ??
              (s.key === 'out_for_delivery' ? order.history.find(h => h.status === 'picked_up') : undefined);
            const at = timestampMs(histEntry?.at);
            const detail = [at === undefined ? null : cairoTime(at, locale), histEntry?.note].filter(Boolean).join(' · ');
            const isOnTheWay = s.key === 'out_for_delivery';
            return (
              <View key={s.key} style={[styles.step, dir.row]}>
                {i < STEPS.length - 1 && (
                  <View
                    style={[
                      styles.connector,
                      dir.isRtl ? styles.connectorRtl : styles.connectorLtr,
                      status === 'done' && { backgroundColor: colors.green },
                    ]}
                  />
                )}
                <View
                  style={[
                    styles.bullet,
                    status === 'done' && { backgroundColor: colors.green, borderColor: colors.green },
                    status === 'now' && { backgroundColor: colors.accent, borderColor: colors.accent },
                  ]}>
                  {status === 'done' && <Icon name="check" size={14} color={colors.onStatus} />}
                  {status === 'now' && <View style={styles.bulletNow} />}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.stTitle, dir.text, status === 'pending' && { color: colors.ink3, fontWeight: font.weights.medium }]}>
                    {isOnTheWay
                      ? t('order.statusOnTheWay', { rider: order.rider?.name ?? t('order.unknownRider') })
                      : t(s.tKey)}
                  </Text>
                  {!!detail && <Text style={[styles.stTime, dir.text]}>{detail}</Text>}
                </View>
                <View style={status === 'pending' && styles.pendingArt}>
                  <Icon
                    name={orderStatusIcon[status === 'now' ? order.status : s.key]}
                    size={status === 'now' ? 44 : 30}
                    appearance="artwork"
                  />
                </View>
              </View>
            );
          })}
        </View>
        )}

        {order.status === 'delivered' &&
          !saveDone &&
          !saveDismissed &&
          !hasUnresolvableMods(order.items) && (
            <View style={styles.saveCard}>
              <View style={[styles.saveHeadRow, dir.row]}>
                <Text style={[styles.saveTitle, dir.text]}>{t('order.saveOrderTitle')}</Text>
                <Pressable
                  onPress={() => {
                    tap();
                    setSaveDismissed(true);
                  }}
                  hitSlop={16}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.cancel')}>
                  <Icon name="close" size={18} color={colors.ink3} />
                </Pressable>
              </View>
              <TextInput
                value={saveName}
                onChangeText={setSaveName}
                style={[styles.saveInput, dir.text]}
                placeholder={t('order.saveOrderTitle')}
                maxLength={40}
                accessibilityLabel={t('order.saveOrderTitle')}
              />
              <Pressable
                disabled={saving || saveName.trim().length === 0}
                onPress={async () => {
                  setSaving(true);
                  try {
                    await db.savedOrders.save({
                      restaurantId: order.restaurantId,
                      restaurantName: order.restaurantName,
                      name: saveName.trim(),
                      items: order.items,
                    });
                    success();
                    track('saved_order_created', { restaurantId: order.restaurantId });
                    setSaveDone(true);
                  } catch (e) {
                    if (e instanceof SavedOrdersCapError) {
                      showAlert(t('order.saveOrderTitle'), t('order.saveOrderCapMsg'), [
                        { text: t('common.cancel'), style: 'cancel' },
                        { text: t('saved.title'), onPress: () => router.push({ pathname: '/saved', params: { tab: 'meals' } }) },
                      ]);
                    } else {
                      showAlert(t('order.saveOrderTitle'), t('common.retry'));
                    }
                  } finally {
                    setSaving(false);
                  }
                }}
                style={[styles.saveBtn, (saving || saveName.trim().length === 0) && { opacity: 0.5 }]}
                accessibilityRole="button"
                accessibilityLabel={t('order.saveOrderCta')}
                accessibilityState={{ disabled: saving || saveName.trim().length === 0, busy: saving }}>
                <IconLabel icon="saved" style={styles.saveBtnText}>{t('order.saveOrderCta')}</IconLabel>
              </Pressable>
            </View>
          )}

        {/* Kitchen briefing echo */}
        {((order.aggregateAllergens && order.aggregateAllergens.length > 0) || order.kitchenNotes) && (
          <View style={styles.briefingCard}>
            <View style={[styles.briefingTitleRow, dir.row]}>
              <Icon name="receipt" size={20} color={colors.ink} />
              <Text style={[styles.briefingTitle, dir.text]}>{t('order.kitchenSees')}</Text>
            </View>
            {order.aggregateAllergens && order.aggregateAllergens.length > 0 && (
              <View style={[styles.briefingAllergenRow, dir.row]}>
                <Icon name="warning" size={20} color={colors.red} />
                <Text style={[styles.briefingAllergens, dir.text]}>
                  {t('cart.allergensPrefix')}:{' '}
                  {order.aggregateAllergens.map((a) => t(`allergy.${a}`)).join(', ')}
                </Text>
              </View>
            )}
            {order.kitchenNotes && <Text style={[styles.briefingNotes, dir.text]}>{order.kitchenNotes}</Text>}
          </View>
        )}

        {!isCancelled && order.addressSnapshot?.kind === 'hotel' && (
          <View style={styles.handoffCard}>
            <View style={[styles.handoffHead, dir.row]}>
              <Icon name="hotel" size={16} color={colors.sea} />
              <Text style={[styles.handoffTitle, dir.text]}>
                {order.addressSnapshot.hotelName ?? t('address.hotel')}
                {order.addressSnapshot.roomNumber
                  ? ` · ${t('address.room')} ${order.addressSnapshot.roomNumber}`
                  : ''}
              </Text>
            </View>
            <Text style={[styles.handoffLine, dir.text]}>
              {handoffLabel(order.addressSnapshot.handoff, t)}
            </Text>
          </View>
        )}

        {/* Follow-my-order. Offered only while the delivery is actually live —
            there is nothing to follow before it moves or after it lands, and
            mig 195 refuses to mint a link for a terminal order anyway. */}
        {!isCancelled && order.status !== 'delivered' && (
          <View style={[styles.shareCard, dir.row]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.shareTitle, dir.text]}>{t('order.shareTitle')}</Text>
              <Text style={[styles.shareSub, dir.text]}>{t('order.shareSubtitle')}</Text>
            </View>
            <Pressable
              onPress={shareToken ? stopSharing : openShareSheet}
              disabled={sharing}
              accessibilityRole="button"
              accessibilityLabel={shareToken ? t('order.shareStop') : t('order.shareCta')}
              accessibilityState={{ busy: sharing, disabled: sharing }}
              style={({ pressed }) => [
                styles.shareBtn,
                dir.row,
                shareToken && styles.shareBtnOn,
                (pressed || sharing) && { opacity: 0.7 },
              ]}>
              <Icon
                name={shareToken ? 'close' : 'share'}
                size={16}
                color={shareToken ? colors.ink : colors.onAccent}
              />
              <Text style={[styles.shareBtnText, shareToken && { color: colors.ink }]}>
                {shareToken ? t('order.shareStop') : t('order.shareCta')}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Rider card */}
        {!terminal && order.rider && (
          <View style={[styles.riderCard, dir.row]}>
            <Image source={{ uri: order.rider.photo }} style={styles.riderPh} />
            <View style={{ flex: 1 }}>
              <View style={[styles.riderNameRow, dir.row]}>
                <Text style={[styles.riderName, dir.text]}>{order.rider.name}</Text>
                <Icon name="verified" size={16} color={colors.sea} />
              </View>
              <View style={[styles.riderMeta, dir.row]}>
                <Text style={[styles.riderMetaText, dir.text]}>{t('vehicle.' + order.rider.vehicle)}</Text>
                <Text style={styles.riderMetaText}>·</Text>
                <View style={styles.plate}>
                  <Text style={styles.plateText}>{order.rider.plate}</Text>
                </View>
                {Number.isFinite(order.rider.rating) && <IconLabel icon="star" size={14} style={styles.riderMetaText}>
                  {formatNumber(order.rider.rating, locale)}
                </IconLabel>}
              </View>
            </View>
            <View style={[{ flexDirection: 'row', gap: 8 }, dir.row]}>
              <Pressable
                onPress={() => {
                  tap();
                  router.push(`/order/${order.id}/chat`);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('order.messageInApp')}
                style={[styles.actBtn, { backgroundColor: colors.accent }]}>
                <Icon name="chat" size={20} color={colors.onAccent} />
              </Pressable>
              {riderPhone && (
                <Pressable
                  onPress={() => contactRider('call', riderPhone)}
                  accessibilityRole="button"
                  accessibilityLabel={t('order.callDriver')}
                  style={[styles.actBtn, { backgroundColor: colors.green }]}>
                  <Icon name="phone" size={20} color={colors.onAccent} />
                </Pressable>
              )}
            </View>
          </View>
        )}

        {!terminal && orderSummary}

        {/* Restaurant contact — shown only here (post-order), never while
            browsing. Lets the customer reach the venue about THIS order. */}
        {!isCancelled && !independent && restaurant?.id === order.restaurantId && (
          <View style={styles.contactCard}>
            {restaurant.address && (
              <View style={[styles.contactAddressRow, dir.row]}>
                <Icon name="location" size={18} color={colors.sea} />
                <Text style={[styles.contactAddr, dir.text]} numberOfLines={2}>{restaurant.address}</Text>
              </View>
            )}
            <View style={[styles.contactActions, dir.row]}>
              <Pressable
                onPress={() => {
                  tap();
                  router.push(`/order/${order.id}/chat`);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('order.messageRestaurant')}
                style={[styles.contactBtn, dir.row]}>
                <Icon name="chat" size={18} color={colors.ink} />
                <Text style={styles.contactBtnText}>{t('order.messageRestaurant')}</Text>
              </Pressable>
              {restaurantDialUrl && (
                <Pressable
                  onPress={() => {
                    tap();
                    Linking.openURL(restaurantDialUrl).catch(() => {});
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t('restaurant.callRestaurant')}
                  style={[styles.contactBtn, dir.row]}>
                  <Icon name="phone" size={18} color={colors.ink} />
                  <Text style={styles.contactBtnText}>{t('restaurant.callRestaurant')}</Text>
                </Pressable>
              )}
              {restaurant.address && (
                <Pressable
                  onPress={() => {
                    tap();
                    const q = encodeURIComponent(
                      `${restaurant.name} ${restaurant.address ?? ''}`.trim(),
                    );
                    Linking.openURL(`https://maps.google.com/?q=${q}`).catch(() => {});
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t('restaurant.viewOnMap')}
                  style={[styles.contactBtn, dir.row]}>
                  <Icon name="compass" size={18} color={colors.ink} />
                  <Text style={styles.contactBtnText}>{t('restaurant.viewOnMap')}</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}

        {canCancel && (
          <Pressable
            onPress={confirmCancel}
            disabled={cancelling}
            accessibilityRole="button"
            accessibilityLabel={t('order.cancelOrder')}
            style={[styles.cancelBtn, cancelling && { opacity: 0.5 }]}>
            <IconLabel icon="cancel" style={styles.cancelBtnText}>{t('order.cancelOrder')}</IconLabel>
          </Pressable>
        )}

        {/* Dev-only shortcut to fast-forward an order to delivered. __DEV__ is
            false in production builds, so a real customer never sees this — in
            the live (Supabase) backend forceDelivered is a no-op anyway. */}
        {__DEV__ && order.status !== 'delivered' && !isCancelled && (
          <Pressable
            onPress={async () => {
              const o = await db.orders.forceDelivered(order.id);
              if (o) setOrder(o);
            }}
            style={styles.debugBtn}
            accessibilityRole="button"
            accessibilityLabel={t('order.markDelivered')}>
            <IconLabel icon="check" style={styles.debugText}>{t('order.markDelivered')}</IconLabel>
          </Pressable>
        )}
      </ScrollView>

      <OrderCelebration
        visible={showCelebration}
        etaText={timing.arrival}
        paymentMethodKind={order?.paymentMethodKind}
        onDone={() => {
          setShowCelebration(false);
          router.setParams({ celebrate: undefined });
        }}
      />

      {/* Shown only after the celebration, so two modals never stack. */}
      <PushPrimer
        restaurantId={order.restaurantId}
        verticalId={order.verticalId}
        visible={primerVisible && !showCelebration}
        context="first_order"
        onAllow={() => {
          setPrimerVisible(false);
          // Record the ask BEFORE the OS dialog: if the app is killed while the
          // system prompt is up, we must not re-prompt on next launch.
          markPrimerAsked();
          void requestPushPermission('first_order');
        }}
        onDismiss={() => {
          setPrimerVisible(false);
          markPrimerAsked();
          track('push_permission', permissionAnalytics('first_order', 'primer_declined'));
        }}
      />
    </View>
  );
}

/**
 * Open the device dialer (tel:) or WhatsApp (with SMS fallback) to reach the
 * driver. No-ops with light haptic feedback if we have no phone number yet
 * (e.g. before a driver has accepted and the rider snapshot is filled).
 */
async function contactRider(mode: 'call' | 'whatsapp', phone?: string): Promise<void> {
  tap();
  const num = normalizeDialString(phone);
  if (!num) return;
  const candidates =
    mode === 'call'
      ? [`tel:${num}`]
      : [`whatsapp://send?phone=${num.replace(/^\+/, '')}`, `sms:${num}`];
  for (const url of candidates) {
    try {
      if (await Linking.canOpenURL(url)) {
        await Linking.openURL(url);
        return;
      }
    } catch {
      // try the next candidate
    }
  }
}

/** Plain-language handoff line for the customer, reusing the address.* labels. */
function handoffLabel(
  handoff: 'lobby' | 'reception' | 'poolside' | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  switch (handoff) {
    case 'lobby':
      return t('address.lobby');
    case 'reception':
      return t('address.reception');
    case 'poolside':
      return t('address.poolside');
    default:
      return t('order.deliveringToRoom');
  }
}

const useStyles = makeStyles((colors) => ({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  map: {
    height: 280,
    backgroundColor: colors.seaSoft,
    position: 'relative',
    overflow: 'hidden',
  },
  destMarker: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.accent,
  },
  riderMarker: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.white,
  },
  riderMarkerStale: {
    backgroundColor: colors.amber,
  },
  liveBadge: {
    position: 'absolute',
    left: 14,
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.green },
  liveText: { color: colors.ink, fontSize: font.sizes.xs, fontWeight: '800', letterSpacing: 0.5 },
  mapNav: { position: 'absolute', left: 14 },

  sheet: {
    flex: 1,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    marginTop: -22,
  },
  grabber: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.line, alignSelf: 'center', marginBottom: 14 },

  etaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  etaLbl: { flexShrink: 1, fontSize: font.sizes.sm, color: colors.ink2, fontWeight: font.weights.bold, letterSpacing: 0.6, textTransform: 'uppercase' },
  receiptHeading: { flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  etaBig: { fontSize: 36, fontWeight: font.weights.extrabold, color: colors.ink, marginTop: 4, letterSpacing: -1 },
  late: { fontSize: font.sizes['4xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  etaMin: { fontSize: font.sizes.lg, color: colors.ink2, fontWeight: font.weights.bold },
  slaChip: { backgroundColor: colors.seaSoft, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
  slaText: { color: colors.sea, fontSize: font.sizes.sm, fontWeight: font.weights.bold },
  orderRef: { marginTop: 6, fontSize: font.sizes.lg, color: colors.ink2, fontWeight: '700' as const, letterSpacing: 0.4 },
  slaLine: { marginTop: 10, fontSize: font.sizes.md, color: colors.ink2, lineHeight: 18 },

  timeline: { marginTop: 18 },
  pendingArt: { opacity: 0.55 },
  step: { flexDirection: 'row', gap: 12, paddingVertical: 6, position: 'relative' },
  connector: { position: 'absolute', top: 28, bottom: -6, width: 2, backgroundColor: colors.line },
  // Bullets column hugs the reading edge, so the connector line moves with it.
  connectorLtr: { left: 10 },
  connectorRtl: { right: 10 },
  bullet: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bulletNow: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.onStatus },
  stTitle: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink },
  stTime: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },

  briefingCard: {
    marginTop: 18,
    padding: 14,
    borderRadius: radius.xl,
    backgroundColor: colors.bgSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  briefingTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  briefingTitle: { flex: 1, fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  briefingAllergenRow: { marginTop: 8, flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  briefingAllergens: {
    flex: 1,
    fontSize: font.sizes.lg,
    color: colors.red,
    fontWeight: font.weights.bold,
  },
  briefingNotes: { marginTop: 6, fontSize: font.sizes.lg, color: colors.ink2, lineHeight: 22 },
  handoffCard: {
    marginTop: 18,
    padding: 14,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.seaSoft,
  },
  handoffHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  handoffTitle: { flex: 1, fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  handoffLine: { marginTop: 6, fontSize: font.sizes.lg, color: colors.ink2 },
  shareCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 14,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  shareTitle: { fontSize: font.sizes.base, fontWeight: '800', color: colors.ink },
  shareSub: { marginTop: 2, fontSize: font.sizes.xs, color: colors.ink2 },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: colors.accent,
  },
  shareBtnOn: { backgroundColor: colors.sand, borderWidth: 1, borderColor: colors.line },
  shareBtnText: { fontSize: font.sizes.sm, fontWeight: '700', color: colors.onAccent },
  riderCard: {
    marginTop: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    backgroundColor: colors.bgSoft2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  riderPh: { width: 54, height: 54, borderRadius: 27, borderWidth: 3, borderColor: colors.white, ...shadow.soft },
  riderNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  riderName: { fontSize: font.sizes.xl, fontWeight: font.weights.extrabold, color: colors.ink },
  riderMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' },
  riderMetaText: { fontSize: font.sizes.md, color: colors.ink2 },
  plate: { backgroundColor: colors.ink, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 4 },
  plateText: { color: colors.onInk, fontSize: font.sizes.xs, fontWeight: '900' as const, letterSpacing: 0.6 },
  actBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  actIcon: { fontSize: 18 },

  summary: {
    marginTop: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
  },
  summaryTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink, marginBottom: 8 },
  summaryLine: { flexDirection: 'row', gap: 10, paddingVertical: 4 },
  summaryItem: { fontSize: font.sizes.lg, color: colors.ink },
  summaryQ: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink2, width: 26 },
  summaryTotal: {
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  summaryFeeRow: {
    marginTop: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  summaryFeeLabel: { fontSize: font.sizes.lg, color: colors.ink2 },
  summaryFeeVal: { fontSize: font.sizes.lg, color: colors.ink2 },
  summarySub: { marginTop: 4, color: colors.ink2, fontSize: font.sizes.md },
  contactCard: {
    marginTop: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    gap: 10,
  },
  contactAddressRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  contactAddr: { flex: 1, fontSize: font.sizes.md, color: colors.ink2, lineHeight: 20 },
  contactActions: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  contactBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.bgSoft,
  },
  contactBtnText: { fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.ink },

  reviewBtn: {
    marginTop: 18,
    backgroundColor: colors.accent,
    padding: 14,
    borderRadius: radius.xl,
    alignItems: 'center',
  },
  reviewBtnText: { color: colors.onAccent, fontSize: font.sizes.xl, fontWeight: font.weights.bold },

  cancelledCard: {
    marginTop: 18,
    padding: 14,
    borderRadius: radius.xl,
    backgroundColor: colors.redSoft,
    borderWidth: 1,
    borderColor: colors.red,
  },
  cancelledTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.red },
  cancelledBody: { marginTop: 6, fontSize: font.sizes.lg, color: colors.ink2, lineHeight: 22 },

  cancelBtn: {
    marginTop: 18,
    padding: 14,
    borderRadius: radius.xl,
    borderWidth: 1.5,
    borderColor: colors.red,
    alignItems: 'center',
  },
  cancelBtnText: { color: colors.red, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
  helpLink: { alignItems: 'center', paddingVertical: 14, marginTop: 4 },
  helpLinkText: { color: colors.sea, fontSize: font.sizes.lg, fontWeight: font.weights.semibold },

  debugBtn: {
    marginTop: 18,
    padding: 12,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line2,
    alignItems: 'center',
  },
  debugText: { color: colors.ink2, fontSize: font.sizes.md, fontWeight: font.weights.bold },

  saveCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    padding: 14,
    marginHorizontal: 16,
    marginTop: 12,
    ...shadow.soft,
  },
  saveHeadRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  saveTitle: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  saveInput: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 10,
    fontSize: font.sizes.lg,
    color: colors.ink,
  },
  saveBtn: {
    marginTop: 10,
    backgroundColor: colors.sea,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { color: colors.onStatus, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
}));
