import { isIndependentPurchase } from '../../src/lib/independentPurchase';
import { useDiscoveryLocation } from '../../src/hooks/DiscoveryLocation';
import { discover } from '../../src/lib/discovery';
import { restaurantCuisineLabel } from '../../src/lib/catalogLanguage';
import { RestaurantThumbnail } from '../../src/components/RestaurantThumbnail';
import { IconLabel } from '../../src/components/IconLabel';
import { effectiveIsOpen } from '../../src/lib/openHours';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTabsClearance } from '../../src/navigation/TabsScroll';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { QuantityStepper } from '../../src/components/QuantityStepper';
import { Icon } from '../../src/components/Icon';
import { priceForLine, useCart, sameBasket } from '../../src/store/cart';
import { MenuPhoto } from '../../src/components/MenuPhoto';
import { useOrderAlert } from '../../src/components/OrderAlert';
import { useT } from '../../src/i18n';
import { formatEgp, formatNumber } from '../../src/lib/format';
import { isCrossSellEligible } from '../../src/lib/crossSell';
import { CartConflictSheet } from '../../src/components/CartConflictSheet';
import { ActiveOrderBanner } from '../../src/components/ActiveOrderBanner';
import { decideRestore } from '../../src/lib/cartSync';
import { basketQuantitiesValid, MAX_LINE_QUANTITY } from '../../src/lib/cartQuantity';
import { basketTiming, cartCheckoutAction } from '../../src/lib/cartCheckoutAction';
import { useCheckoutAvailability } from '../../src/lib/useCheckoutAvailability';
import { CARD_PAYMENTS_ENABLED } from '../../src/lib/payments';
import { serviceDestination } from '../../src/lib/homeServices';
import { restoreServerCart, restoreFailureReason } from '../../src/lib/cartRestore';
import { isBackendLive } from '../../src/data';
import type { ServerCart } from '../../src/data/types';
import { success, tap } from '../../src/haptics';
import { db } from '../../src/data';
import type { CartItem, CheckoutQuote, MenuItem, Restaurant } from '../../src/data/types';
import { track } from '../../src/lib/analytics';
import { useSession, type Locale } from '../../src/store/session';
import { useDirection } from '../../src/lib/direction';

export default function CartTab() {
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const tabsClearance = useTabsClearance();
  const floatAction = Platform.OS === 'ios';
  const [actionHeight, setActionHeight] = useState(70 + tabsClearance);
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const lines = useCart((s) => s.lines);
  const checkoutKey = useCart(s => s.checkoutKey);
  const invalidQuantity = !basketQuantitiesValid(lines);
  const restaurantId = useCart((s) => s.restaurantId);
  const restaurantName = useCart((s) => s.restaurantName);
  const subtotal = useCart((s) => s.subtotal());
  const setQuantity = useCart((s) => s.setQuantity);
  const remove = useCart((s) => s.remove);
  // clearEverywhere, not clear: an explicit empty is one of the two cases that
  // should retire the SERVER cart too (the other is a confirmed placement).
  // Plain clear() is local-only and belongs to sign-out — see the store.
  const clearEverywhere = useCart((s) => s.clearEverywhere);
  const showAlert = useOrderAlert();
  // Recheck on focus, resume and while the basket stays open. Checkout owns
  // the address-specific schedule lookup and the final placement checks.
  const availability = useCheckoutAvailability(restaurantId, null, false);
  const venue = availability.restaurant;
  const timing = basketTiming(venue, availability.checked);
  const open = timing === 'open';
  const addressId = useSession(s => s.selectedAddressId);
  const [preview, setPreview] = useState<{key: string; quote: CheckoutQuote; inRange: boolean; eta: number | null} | null>(null);
  const quoteKey = JSON.stringify([restaurantId, addressId, subtotal]);
  const current = open && preview?.key === quoteKey ? preview : null;
  const cashUnavailable = (!CARD_PAYMENTS_ENABLED || isIndependentPurchase(restaurantId)) && venue?.acceptsCash === false;
  const isStore = !!venue && venue.verticalId !== 'food';
  const shortBy = current && !current.quote.belowMinimum ? 0
    : Math.max(0, (current?.quote.minimumOrderEgp ?? venue?.minOrderEgp ?? 0) - subtotal);
  const openMenu = () => restaurantId && router.push(`/restaurant/${restaurantId}`);
  const chooseAddress = () => router.push('/address/picker');

  // Quote only while the cart is visible. A menu price is not a delivery guarantee.
  useFocusEffect(useCallback(() => {
    setPreview(null);
    if (!restaurantId || !addressId || !open) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const [quote, route] = await Promise.all([
          db.orders.quoteCheckout(restaurantId, addressId, subtotal, 0),
          db.orders.checkDeliveryFeasibility(restaurantId, addressId),
        ]);
        if (active) setPreview({ key: quoteKey, quote, inRange: route.inRange, eta: route.etaMinutes });
      } catch {
        // Checkout rechecks the address and quote before any order can be placed.
        if (active) setPreview(null);
      }
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [restaurantId, addressId, subtotal, quoteKey, open]));

  const confirmClear = () => {
    const snapshot = useCart.getState();
    showAlert(t('cart.emptyConfirm'), [t('cart.emptyWarning'), snapshot.checkoutKey && t('orders.reorderPending')].filter(Boolean).join(' '), [
      { text: t('orders.reorderKeep'), style: 'cancel' },
      ...(snapshot.checkoutKey ? [{ text: t('orders.reorderReviewCheckout'), onPress: () => router.push('/checkout') }] : []),
      { text: t('cart.clear'), style: 'destructive', onPress: () => {
        if (sameBasket(snapshot, useCart.getState())) void clearEverywhere();
        else showAlert(t('cart.updatedWhileReviewing'));
      } },
    ]);
  };

  // ---- Cross-device cart reconciliation (Package 02 Slice D) --------------
  // On focus, compare this device's basket against the stored one. A difference
  // is ALWAYS shown to the customer (never auto-resolved) — see decideRestore.
  const adoptPrepared = useCart((s) => s.adoptPrepared);
  const setServerVersion = useCart((s) => s.setServerVersion);
  const syncToServer = useCart((s) => s.syncToServer);
  const [conflict, setConflict] = useState<{
    cart: ServerCart;
    sameRestaurant: boolean;
    stale: boolean;
    name: string;
  } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [restoreNotice, setRestoreNotice] = useState('');
  const explainRestore = (restored: Awaited<ReturnType<typeof restoreServerCart>>) => {
    setRestoreNotice(restored.droppedCount
      ? t('cart.itemsUnavailable', { count: formatNumber(restored.droppedCount, locale) })
      : restored.changed ? t('cart.updatedWhileReviewing') : t('cart.restoredBody'));
  };
  // Check once per mount. A cart edited locally then re-checked would fight the
  // debounced sync, and the conflict is a startup question, not a per-keystroke one.
  const conflictChecked = useRef(false);

  useEffect(() => {
    if (!isBackendLive || conflictChecked.current) return;
    conflictChecked.current = true;
    let cancelled = false;
    const initial = useCart.getState();
    if (initial.checkoutKey) return;
    (async () => {
      try {
        const server = await db.cart.get();
        if (cancelled || !sameBasket(useCart.getState(), initial)) return;
        const decision = decideRestore(useCart.getState(), server);
        if (decision.kind === 'in_sync') {
          setServerVersion(decision.cart.version);
          return;
        }
        if (decision.kind === 'adopt_server') {
          // Local basket is empty, so there is nothing to lose: bring the saved
          // cart back without asking. It still goes through prepare_cart.
          try {
            const restored = await restoreServerCart(decision.cart);
            if (cancelled || !sameBasket(useCart.getState(), initial)) return;
            explainRestore(restored);
            if (restored.lines.length) adoptPrepared({ ...restored, version: decision.cart.version });
            track('cart_restored', {
              source: 'server_cart',
              lineCount: restored.lines.length,
              droppedCount: restored.droppedCount,
              stale: decision.stale,
            });
          } catch (e) {
            // A failed restore must leave the (empty) local cart alone.
            track('cart_restore_failed', { reason: restoreFailureReason(e) });
          }
          return;
        }
        if (decision.kind === 'ask') {
          const name =
            (await db.restaurants.get(decision.cart.restaurantId ?? '').catch(() => null))?.name ??
            t('cart.title');
          if (cancelled) return;
          setConflict({
            cart: decision.cart,
            sameRestaurant: decision.sameRestaurant,
            stale: decision.stale,
            name,
          });
          track('cart_conflict_shown', {
            sameRestaurant: decision.sameRestaurant,
            stale: decision.stale,
          });
        }
      } catch {
        // Offline, or the RPC is not deployed. The local basket is authoritative
        // and untouched; the next launch tries again.
      }
    })();
    return () => {
      cancelled = true;
    };
    // Deliberately mount-only: `lines`/`restaurantId` are read once as the
    // starting state. Re-running on every edit would re-ask mid-shopping.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const keepLocalCart = () => {
    setConflict(null);
    track('cart_conflict_resolved', { choice: 'local' });
    // Force this device's basket to win by writing on top of the server's
    // current version. Re-read it first: the local serverVersion is -1 or stale
    // by definition here, so reusing it would just conflict again.
    void (async () => {
      try {
        const current = await db.cart.get();
        setServerVersion(current?.version ?? 0);
        syncToServer();
      } catch {
        // Next mutation retries.
      }
    })();
  };

  const useSavedCart = () => {
    if (!conflict || useCart.getState().checkoutKey) return;
    setResolving(true);
    const selected = useCart.getState();
    void (async () => {
      try {
        const restored = await restoreServerCart(conflict.cart);
        if (!sameBasket(useCart.getState(), selected)) {
          setConflict(null);
          setResolving(false);
          return;
        }
        explainRestore(restored);
        if (!restored.lines.length) {
          setConflict(null);
          setResolving(false);
          return;
        }
        adoptPrepared({ ...restored, version: conflict.cart.version });
        track('cart_conflict_resolved', { choice: 'saved' });
        track('cart_restored', {
          source: 'conflict_sheet',
          lineCount: restored.lines.length,
          droppedCount: restored.droppedCount,
          stale: conflict.stale,
        });
        setConflict(null);
      } catch (e) {
        track('cart_restore_failed', { reason: restoreFailureReason(e) });
        // Keep the sheet open on failure rather than silently falling back to a
        // basket the customer did not choose.
        setResolving(false);
        return;
      }
      setResolving(false);
    })();
  };

  // Cross-sell rail: review each suggestion on the same item screen as menu additions.
  // Eligibility (no required modifiers, in stock, NOT prescription-only) lives
  // in `isCrossSellEligible` — see src/lib/crossSell.ts for why Rx is excluded.
  const cartItemIds = useMemo(() => new Set(lines.map((l) => l.itemId)), [lines]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  useEffect(() => {
    if (!restaurantId || lines.length === 0) {
      setMenuItems([]);
      return;
    }
    let cancelled = false;
    setMenuItems([]);
    db.menus.forRestaurant(restaurantId).then((m) => {
      if (!cancelled) setMenuItems(m.items);
    }).catch(() => { /* Suggestions are optional. */ });
    return () => {
      cancelled = true;
    };
  }, [restaurantId, lines.length > 0]);

  // An older local basket can predate the prescription restriction. Leave
  // deletion to the shopper and keep a pending checkout receipt reachable.
  const prescriptionIds = useMemo(() => new Set(menuItems
    .filter(item => item.restaurantId === restaurantId && item.requiresPrescription && cartItemIds.has(item.id))
    .map(item => item.id)), [menuItems, restaurantId, cartItemIds]);
  const hasPrescription = prescriptionIds.size > 0;
  const action = cartCheckoutAction({ timing, pending: !!checkoutKey, hasPrescription, cashUnavailable, invalidQuantity });

  const suggestions = useMemo(
    () =>
      menuItems
        .filter((i) => i.restaurantId === restaurantId && isCrossSellEligible(i) && !cartItemIds.has(i.id))
        .sort((a, b) => a.priceEgp - b.priceEgp)
        .slice(0, 6),
    [menuItems, cartItemIds, restaurantId],
  );

  const { origin, approximate, zone } = useDiscoveryLocation();
  const [candidates, setCandidates] = useState<Restaurant[]>([]);
  useEffect(() => {
    if (lines.length > 0) return;
    let cancelled = false;
    db.restaurants.list().then(rs => {
      if (!cancelled) setCandidates(rs.filter(effectiveIsOpen));
    }).catch(() => { if (!cancelled) setCandidates([]); });
    return () => { cancelled = true; };
  }, [lines.length]);
  const nearby = useMemo(() => discover(candidates, zone, origin, approximate).slice(0, 4), [candidates, zone, origin, approximate]);

  if (lines.length === 0) {
    return (
      <ScrollView
        style={{ flex: 1, marginTop: insets.top }}
        contentContainerStyle={[styles.emptyWrap, { paddingTop: 40, paddingBottom: tabsClearance }]}>
        <ThemedStatusBar />
        <View style={styles.emptyVisual} accessible={false}>
          <Icon name="cart" size={58} />
        </View>
        <Text style={[styles.emptyTitle, dir.text]}>{t('empty.cart.title')}</Text>
        <Text style={[styles.emptySub, dir.text]}>{t('empty.cart.body')}</Text>
        {!!restoreNotice && <Text accessibilityLiveRegion="polite" style={[styles.notes, dir.text]}>{restoreNotice}</Text>}
        {nearby.length > 0 && (
          <View style={{ width: '100%', marginTop: 24, paddingHorizontal: 16 }}>
            <Text style={[styles.nearbyTitle, dir.text]}>{t(origin || zone ? 'cart.nearbyTitle' : 'journey.explore')}</Text>
            <View style={{ gap: 10, marginTop: 10 }}>
              {nearby.map((r) => (
                <Pressable
                  key={r.id}
                  onPress={() => {
                    tap();
                    router.push(`/restaurant/${r.id}` as never);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={[r.name, restaurantCuisineLabel(r, locale)].filter(Boolean).join(', ')}
                  style={[styles.nearbyRow, dir.row]}>
                  <RestaurantThumbnail restaurant={r} size={48} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.nearbyName, dir.text]} numberOfLines={1}>
                      {r.name}
                    </Text>
                    {r.rating > 0 && r.ratingCount > 0 ? (
                      <IconLabel icon="star" size={13} style={styles.nearbySub} numberOfLines={1}>
                        {formatNumber(r.rating, locale)} · {restaurantCuisineLabel(r, locale)}
                      </IconLabel>
                    ) : (
                      <Text style={[styles.nearbySub, dir.text]} numberOfLines={1}>{restaurantCuisineLabel(r, locale)}</Text>
                    )}
                  </View>
                </Pressable>
              ))}
            </View>
          </View>
        )}
        <View style={{ marginTop: 24, width: '70%' }}>
          <PrimaryButton icon="search" label={t('cart.browse')} onPress={() => router.replace('/(tabs)/browse')} />
          {isBackendLive && <PrimaryButton variant="ghost" icon="share" label={t('group.title')} onPress={() => router.push('/group')} />}
        </View>
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {/* ThemedStatusBar, not <StatusBar style="dark" />: the hardcoded variant
          is what dark mode replaced — it renders dark glyphs on a dark canvas. */}
      <ThemedStatusBar />
      <CartConflictSheet
        visible={conflict !== null}
        savedRestaurantName={conflict?.name ?? ''}
        sameRestaurant={conflict?.sameRestaurant ?? false}
        stale={conflict?.stale ?? false}
        resolving={resolving}
        onKeepLocal={keepLocalCart}
        onUseSaved={useSavedCart}
      />
      <View style={[styles.header, dir.row, { paddingTop: insets.top + 12 }]}>
        <Text style={[styles.title, dir.text]}>{t('cart.title')}</Text>
        <Pressable
          style={{ minHeight: 44, justifyContent: 'center' }}
          onPress={confirmClear}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('cart.clear')}>
          <IconLabel icon="trash" style={[styles.clear, dir.text]}>{t('cart.clear')}</IconLabel>
        </Pressable>
      </View>

      {/* The floating pill would cover the checkout bar, so a filled cart shows it here. */}
      <ActiveOrderBanner inline />

      <ScrollView
        scrollIndicatorInsets={floatAction ? { bottom: actionHeight } : undefined}
        contentContainerStyle={{ padding: 16, paddingBottom: 24 + (floatAction ? actionHeight : 0) }}>
        {!!restoreNotice && <Text accessibilityLiveRegion="polite" style={[styles.nearbySub, dir.text, { marginBottom: 12 }]}>{restoreNotice}</Text>}
        <View style={styles.card}>
          <Text style={[styles.cardTitle, dir.text]}>
            {t('cart.from', { name: restaurantName ?? '' })}
          </Text>
          {!open && (
            <View style={[styles.row, dir.row]}>
              <Text testID="cart-availability" accessibilityLiveRegion="polite" style={[styles.clear, dir.text]}>
                {t(timing === 'checking' ? 'common.loading'
                  : timing === 'unavailable' ? 'restaurant.availabilityUnknown' : 'restaurant.closed')}
              </Text>
              {timing !== 'checking' && action !== 'retry' && (
                <Pressable accessibilityRole="button" onPress={availability.retry} style={{ minHeight: 44, justifyContent: 'center' }}>
                  <IconLabel icon="refresh" style={styles.clear}>{t('common.retry')}</IconLabel>
                </Pressable>
              )}
            </View>
          )}
          <View style={{ marginTop: 6 }}>
            {lines.map((l) => (
              <CartLineRow
                key={l.lineId}
                line={l}
                prescription={prescriptionIds.has(l.itemId)}
                editable={open || timing === 'schedule'}
                onTapEdit={() => {
                  tap();
                  router.push(`/item/${l.itemId}?lineId=${l.lineId}`);
                }}
                onChangeQty={(n) => setQuantity(l.lineId, Math.min(n, MAX_LINE_QUANTITY))}
                onRemove={() => {
                  const current = useCart.getState();
                  if (current.checkoutKey && current.lines.length === 1) {
                    confirmClear();
                    return;
                  }
                  success();
                  remove(l.lineId);
                }}
                noteLabel={t('cart.noteLabel')}
                allergensPrefix={t('cart.allergensPrefix')}
                allergyLabels={(l.allergens ?? []).map((a) => t(`allergy.${a}`))}
                removeLabel={t('cart.remove')}
                locale={locale}
              />
            ))}
          </View>
          {open && <Pressable onPress={openMenu} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center' }}>
            <IconLabel icon="add" style={styles.clear}>{t('cart.addMore', { name: restaurantName || venue?.name || '' })}</IconLabel>
          </Pressable>}
          {open && isBackendLive && venue?.verticalId === 'food' && <PrimaryButton variant="ghost" icon="share" label={t('group.title')} onPress={() => router.push('/group')} />}
        </View>

        <View style={[styles.card, { marginTop: 14 }]}>
          {invalidQuantity && <Text accessibilityRole="alert" style={[styles.notes, dir.text]}>{t('cart.quantityLimit')}</Text>}
          {cashUnavailable && <Text accessibilityRole="alert" style={[styles.notes, dir.text]}>{t('checkout.cashUnavailable')}</Text>}
          {open && shortBy > 0 && <Pressable onPress={openMenu} accessibilityRole="button">
            <IconLabel icon="warning" style={styles.clear}>{t('checkout.minOrderShort', { amount: formatEgp(shortBy, locale) })}</IconLabel>
          </Pressable>}
          <View style={[styles.row, dir.row]}>
            <Text style={styles.clear}>{t('checkout.subtotal')}</Text>
            <Text style={styles.linePrice}>{formatEgp(subtotal, locale)}</Text>
          </View>
          {!open ? null : current && !current.inRange ? <Pressable accessibilityRole="button" onPress={chooseAddress}>
            <Text style={[styles.notes, dir.text]}>{t(isStore ? 'checkout.storeOutOfRange' : 'error.outOfRange')}</Text>
          </Pressable> : current ? <>
            {([
              ['checkout.delivery', current.quote.deliveryFeeEgp],
              ['checkout.serviceFee', current.quote.serviceFeeEgp],
              ['checkout.smallOrderFee', current.quote.smallOrderFeeEgp],
              ['checkout.promoTitle', -current.quote.discountEgp],
            ] as const).map(([key, value]) => key === 'checkout.delivery' || value !== 0 ? (
              <View key={key} style={[styles.row, dir.row]}>
                <Text style={styles.nearbySub}>{t(key)}</Text>
                <Text style={styles.nearbySub}>{formatEgp(value, locale)}</Text>
              </View>
            ) : null)}
            <View style={[styles.row, dir.row]}>
              <Text style={[styles.clear, { flexShrink: 1 }]}>{t('cart.estimatedTotal')}</Text>
              <Text style={styles.linePrice}>{formatEgp(current.quote.totalEgp, locale)}</Text>
            </View>
            {!!current.eta && <Text style={[styles.notes, dir.text]}>{t('checkout.estimatedDelivery', { minutes: formatNumber(current.eta, locale) })}</Text>}
          </> : <>
            {venue && <View style={[styles.row, dir.row]}>
              <Text style={[styles.nearbySub, { flexShrink: 1 }]}>{t('menu.deliveryEstimate')}</Text>
              <Text style={styles.nearbySub}>{formatEgp(venue.deliveryFeeEgp, locale)}</Text>
            </View>}
            <Text style={[styles.notes, dir.text]}>{t('cart.finalAtCheckout')}</Text>
            {!addressId && <PrimaryButton variant="ghost" label={t('address.chooseAddress')} onPress={chooseAddress} />}
          </>}
        </View>

        {open && suggestions.length > 0 && (
          <View style={{ marginTop: 16 }}>
            <Text style={[styles.nearbyTitle, dir.text]}>{t('cart.alsoAdd')}</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 10, paddingTop: 10 }}>
              {suggestions.map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() => router.push(`/item/${item.id}?source=cart`)}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('cart.alsoAdd')}: ${item.name}`}
                  style={styles.suggestCard}>
                  <MenuPhoto uri={item.image} restaurant={venue} style={styles.suggestImg} size={42} />
                  <Text {...dir.nameProps} style={[styles.suggestName, dir.nameText]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <View style={styles.suggestRow}>
                    <Text style={styles.suggestPrice}>{formatEgp(item.priceEgp, locale)}</Text>
                    <View style={styles.suggestPlus}>
                      <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={15} />
                    </View>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}
      </ScrollView>

      <View
        pointerEvents={floatAction ? 'box-none' : 'auto'}
        onLayout={floatAction ? e => setActionHeight(e.nativeEvent.layout.height) : undefined}
        style={[styles.bottom, floatAction && styles.floating, { paddingBottom: tabsClearance }]}>
        <PrimaryButton
          variant="floating"
          icon={action === 'retry' ? 'refresh' : action === 'schedule' ? 'clock'
            : action === 'recover' ? 'orderReceipt' : action === 'removePrescription' ? 'warning' : action === 'chooseNearby' ? 'search' : current?.quote.belowMinimum ? 'add' : 'orderReceipt'}
          testID="cart-checkout"
          loading={action === 'checking'}
          disabled={action === 'removePrescription' || action === 'invalidQuantity'}
          label={action === 'recover' ? t('orders.reorderReviewCheckout')
            : action === 'checking' ? t('common.loading')
            : action === 'retry' ? t('common.retry')
            : action === 'schedule' ? t('checkout.timingSchedule')
            : action === 'removePrescription' ? t('cart.removePrescription')
            : action === 'chooseNearby' ? t(isStore ? 'checkout.chooseNearbyStore' : 'checkout.chooseNearby')
            : current && !current.inRange ? t('address.chooseAddress') : current?.quote.belowMinimum
            ? t('checkout.minOrderShort', { amount: formatEgp(shortBy, locale) })
            : current ? t('cart.checkout', { amount: formatEgp(current.quote.totalEgp, locale) }) : t('cart.continueCheckout')}
          onPress={action === 'recover' ? () => router.push('/checkout')
            : action === 'retry' ? availability.retry
            : action === 'checking' || action === 'removePrescription' || action === 'invalidQuantity' ? () => {}
            : action === 'chooseNearby' ? () => router.push(serviceDestination(venue?.verticalId ?? 'food'))
            : current && !current.inRange ? chooseAddress : current?.quote.belowMinimum ? openMenu : () => router.push('/checkout')}
        />
      </View>
    </View>
  );
}

interface RowProps {
  line: CartItem;
  prescription: boolean;
  editable: boolean;
  onTapEdit: () => void;
  onChangeQty: (n: number) => void;
  onRemove: () => void;
  noteLabel: string;
  allergensPrefix: string;
  allergyLabels: string[];
  removeLabel: string;
  locale: Locale;
}

function CartLineRow({
  line,
  prescription,
  editable,
  onTapEdit,
  onChangeQty,
  onRemove,
  noteLabel,
  allergensPrefix,
  allergyLabels,
  removeLabel,
  locale,
}: RowProps) {
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const swipeRef = useRef<Swipeable>(null);
  const t = useT();
  const canEdit = editable && !prescription;
  const portions = line.modifierChoices.map(choice => choice.optionName).join(' · ');
  const choices = portions && line.quantity > 1 ? t('item.perMeal', { choices: portions }) : portions;
  const note = line.notes ? `${noteLabel}: ${line.notes}` : '';
  const allergyWarning = allergyLabels.length ? `${allergensPrefix}: ${allergyLabels.join(', ')}` : '';
  // Native screen readers group these children into one edit button. Two
  // servings of the same dish can have entirely different kitchen instructions.
  const description = [line.name, choices, note, allergyWarning && !note.includes(allergyWarning) ? allergyWarning : '']
    .filter(Boolean).join(', ');
  const lineTotal = formatEgp(priceForLine(line), locale);
  const spokenLine = [prescription ? description + ', ' + t('item.rxNote') : description, t('item.quantity') + ' ' + formatNumber(line.quantity, locale),
    t('checkout.total') + ' ' + lineTotal].join(', ');
  const removeLineLabel = removeLabel + ' · ' + description;

  const renderRightActions = () => (
    <Pressable
      onPress={() => {
        swipeRef.current?.close();
        onRemove();
      }}
      accessibilityRole="button"
      accessibilityLabel={removeLineLabel}
      style={styles.swipeAction}>
      <Icon name="trash" size={24} color={colors.onStatus} />
      <Text style={styles.swipeLabel}>{removeLabel}</Text>
    </Pressable>
  );

  return (
    <Swipeable
      ref={swipeRef}
      renderRightActions={dir.isRtl ? undefined : renderRightActions}
      renderLeftActions={dir.isRtl ? renderRightActions : undefined}
      overshootRight={false}
      overshootLeft={false}>
      <View style={styles.line}>
        <Pressable
          onPress={onTapEdit}
          disabled={!canEdit}
          accessibilityRole={canEdit ? 'button' : 'text'}
          accessibilityLabel={spokenLine}
          accessibilityHint={canEdit ? t('cart.tapToEdit') : undefined}
          style={({ pressed }) => [styles.lineEditBody, dir.row, pressed && { opacity: 0.85 }]}>
          <MenuPhoto uri={line.image} style={styles.ph} size={34} />
          <View style={styles.lineContent}>
            <Text {...dir.nameProps} style={[styles.lineName, dir.nameText]} numberOfLines={1}>
              {line.name}
            </Text>
            {choices ? (
              <Text style={[styles.mods, dir.text]}>
                {choices}
              </Text>
            ) : null}
            {note ? (
              <Text style={[styles.notes, dir.text]}>
                {note}
              </Text>
            ) : null}
            {allergyWarning ? (
              <IconLabel icon="warning" size={14} style={styles.allergens}>{allergyWarning}</IconLabel>
            ) : null}
            {prescription
              ? <IconLabel icon="warning" size={14} style={styles.allergens}>{t('item.rxNote')}</IconLabel>
              : canEdit && <IconLabel icon="edit" size={13} style={styles.nearbySub}>{t('cart.tapToEdit')}</IconLabel>}
          </View>
        </Pressable>
        <Pressable
          onPress={onRemove}
          hitSlop={10}
          style={[styles.trashBtn, dir.isRtl ? styles.trashBtnRtl : styles.trashBtnLtr]}
          accessibilityRole="button"
          testID={`cart-remove-${line.lineId}`}
          accessibilityLabel={removeLineLabel}>
          <Icon name="trash" size={19} color={colors.red} />
        </Pressable>
        <View style={[styles.row, dir.row]}>
          {!canEdit
            ? <Text style={styles.notes}>{t('item.quantity')} · {formatNumber(line.quantity, locale)}</Text>
            : <QuantityStepper value={line.quantity} onChange={onChangeQty} min={1} max={MAX_LINE_QUANTITY} label={description} size="sm" />}
          <Text style={styles.linePrice}>{lineTotal}</Text>
        </View>
      </View>
    </Swipeable>
  );
}

const useStyles = makeStyles((colors) => ({
  emptyWrap: { alignItems: 'center', paddingHorizontal: 24 },
  emptyVisual: {
    width: 80,
    height: 80,
    borderRadius: radius.xl,
    backgroundColor: colors.seaSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nearbyTitle: {
    fontSize: font.sizes.sm,
    color: colors.ink2,
    fontWeight: font.weights.bold,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  nearbyRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    padding: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  nearbyName: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  nearbySub: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },
  emptyTitle: {
    fontSize: font.sizes['7xl'],
    fontWeight: font.weights.extrabold,
    color: colors.ink,
    marginTop: 12,
  },
  emptySub: { fontSize: font.sizes.lg, color: colors.ink2, marginTop: 8, textAlign: 'center' },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  title: { fontSize: 32, fontWeight: font.weights.extrabold, letterSpacing: -0.8, color: colors.ink },
  clear: { color: colors.ink2, fontSize: font.sizes.lg, fontWeight: font.weights.semibold },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    padding: 14,
    ...shadow.soft,
    overflow: 'hidden',
  },
  cardTitle: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  line: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.surface,
  },
  lineEditBody: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingEnd: 38 },
  lineContent: { flex: 1 },
  ph: { width: 54, height: 54, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  lineName: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  trashBtn: {
    position: 'absolute',
    top: 12,
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trashBtnLtr: { right: 0 },
  trashBtnRtl: { left: 0 },
  mods: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 3 },
  notes: { fontSize: font.sizes.sm, color: colors.ink3, marginTop: 2, fontStyle: 'italic' },
  allergens: {
    fontSize: font.sizes.sm,
    color: colors.amber,
    marginTop: 3,
    fontWeight: font.weights.bold,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
  linePrice: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  swipeAction: {
    backgroundColor: colors.red,
    justifyContent: 'center',
    alignItems: 'center',
    width: 90,
    gap: 4,
  },
  swipeLabel: { color: colors.onStatus, fontSize: font.sizes.sm, fontWeight: font.weights.bold },
  suggestCard: {
    width: 132,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 8,
    ...shadow.soft,
  },
  suggestImg: { width: '100%', height: 78, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  suggestName: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold, marginTop: 6 },
  suggestRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  suggestPrice: { fontSize: font.sizes.md, color: colors.ink2, fontWeight: font.weights.semibold },
  suggestPlus: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.seaSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floating: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    borderTopWidth: 0, backgroundColor: 'transparent',
  },
  bottom: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
}));
