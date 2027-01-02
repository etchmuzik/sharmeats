import { RewardCodes, useWalletOwner } from '../src/components/RewardCodes';
import { rewardLabel } from '../src/lib/rewardCodes';
import { IconLabel } from '../src/components/IconLabel';
import { useOrderAlert } from '../src/components/OrderAlert';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useKeyboardVisible } from '../src/lib/useKeyboardVisible';
import { useFocusEffect, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
// expo-crypto is imported lazily inside makeIdempotencyKey so a native-module
// failure can never throw at module-eval / checkout render. See the helper below.
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../src/components/BackButton';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { AllergyChipRow } from '../src/components/AllergyChipRow';
import { isIndependentPurchase } from '../src/lib/independentPurchase';
import { KitchenBriefing } from '../src/components/KitchenBriefing';
import { CheckoutStepper } from '../src/components/CheckoutStepper';
import { CheckoutAddressKinds } from '../src/components/CheckoutAddressKinds';
import { CheckoutMeetingPoint } from '../src/components/CheckoutMeetingPoint';
import { changeOptions } from '../src/lib/checkoutDetails';
import { CheckoutPromiseCard } from '../src/components/CheckoutPromiseCard';
import { DropoffPreferenceCard, getVisibleChips } from '../src/components/DropoffPreferenceCard';
import { Icon, type IconName } from '../src/components/Icon';
import { font, radius, shadow } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { kitchenNoteTranslations, useT } from '../src/i18n';
import { checkoutAllergens } from '../src/lib/itemCustomization';
import { useDirection } from '../src/lib/direction';
import { priceForLine, useCart } from '../src/store/cart';
import { basketQuantitiesValid } from '../src/lib/cartQuantity';
import { checkoutSnapshot, lookupCheckoutReceipt, type CheckoutSnapshot } from '../src/lib/checkoutRecovery';
import { readWithDeadline } from '../src/lib/readWithDeadline';
import { serviceDestination } from '../src/lib/homeServices';
import { useSession } from '../src/store/session';
import { db } from '../src/data';
import type { Address, CheckoutQuote, DropoffPreference, PaymentMethod } from '../src/data/types';
import { formatEgp, formatNumber } from '../src/lib/format';
import { prepareReorder } from '../src/lib/prepareCart';
import { describeReorderChanges } from '../src/lib/reorderCheck';
import { formatCurrencyAtRate, fxRateLineAtRate, ALL_CURRENCIES } from '../src/currency/fx';
import { resolveCheckoutRate, watchCheckoutRate } from '../src/currency/rates';
import { success, selection } from '../src/haptics';
import { CARD_PAYMENTS_ENABLED, CASH_ON_DELIVERY_METHOD, isTrustedPaymobCheckoutUrl, localizedPayment } from '../src/lib/payments';
import { captureError, track } from '../src/lib/analytics';
import { createCheckoutMetrics } from '../src/lib/checkoutMetrics';
import { newCheckoutId } from '../src/lib/checkoutId';
import { customerErrorKey } from '../src/lib/customerError';
import { radioAccessibilityState } from '../src/lib/accessibility';
import { LEGAL_URLS, openLegal } from '../src/legal';
import { scheduledOrdersEnabled } from '../src/lib/scheduledOrders';
import { availabilityLabel, cairoTime, checkoutTimeAvailable, deliveryTimeLabels, emptyDeliverySlotsLabel, effectiveIsOpen } from '../src/lib/openHours';
import { useCheckoutAvailability } from '../src/lib/useCheckoutAvailability';
import {
  cashTenderForTotal,
  composeDriverDropoffNote,
  type CashTender,
} from '../src/lib/cashChange';
import { phoneDigits, toLatinDigits } from '../src/lib/phoneInput';
import { EMPTY_DROPOFF_DRAFT, dropoffForAddress, editDropoff, type DropoffDraft } from '../src/lib/dropoffDraft';

// A session phone is only worth prefilling when it looks like a real number:
// starts with + or a digit and carries at least 8 digits (same bar as the
// phoneValid check below). Guest sessions store the literal sentinel 'guest'
// as their phone (onboarding's signIn('guest')), which must never leak into
// the contact field.
function isPrefillablePhone(phone: string | null): phone is string {
  if (!phone) return false;
  if (!/^[+\d]/.test(toLatinDigits(phone.trim()))) return false;
  return phoneDigits(phone).length >= 8;
}

export default function Checkout() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const showAlert = useOrderAlert();
  const dir = useDirection();
  const lines = useCart((s) => s.lines);
  const restaurantId = useCart((s) => s.restaurantId);
  const restaurantName = useCart((s) => s.restaurantName);
  const subtotal = useCart((s) => s.subtotal());
  const invalidQuantity = !basketQuantitiesValid(lines);

  const selectedAddressId = useSession((s) => s.selectedAddressId);
  const sessionPhone = useSession((s) => s.phone);
  const isSignedIn = useSession((s) => s.isSignedIn);
  const currency = useSession((s) => s.currency);
  const [, invalidateRate] = useState(0);
  useFocusEffect(useCallback(() => {
    if (currency === 'EGP') return;
    const watch = () => watchCheckoutRate(currency, () => invalidateRate(n => n + 1));
    let stop = watch();
    const subscription = AppState.addEventListener('change', state => {
      stop();
      if (state === 'active') stop = watch();
    });
    return () => {
      subscription.remove();
      stop();
    };
  }, [currency]));
  const setCurrency = useSession((s) => s.setCurrency);
  const locale = useSession((s) => s.locale);
  // Hide the FX/currency picker for locals on the default rail (AR + EGP).
  const showCurrencyPicker = !(locale === 'ar' && currency === 'EGP');
  const canSchedule = scheduledOrdersEnabled(restaurantId);

  const [addressRead, setAddressRead] = useState<{ id: string; value: Address | null; failed: boolean } | null>(null);
  const [addressRevision, setAddressRevision] = useState(0);
  const currentAddress = addressRead?.id === selectedAddressId ? addressRead : null;
  const address = currentAddress?.value ?? null;
  const independent = isIndependentPurchase(restaurantId);
  const cardsAllowed = CARD_PAYMENTS_ENABLED && !independent;
  const [selectedPayment, setPayment] = useState<PaymentMethod | null>(null);
  const [methodError, setMethodFailed] = useState(false);
  const [methodRevision, setMethodRevision] = useState(0);
  const [multipleMethods, setCanPickPayment] = useState(false);
  // Apply this during render as well as at submission. A restored basket can
  // replace a card-eligible basket before the focus effect refreshes methods.
  const payment = cardsAllowed ? selectedPayment : CASH_ON_DELIVERY_METHOD;
  const canPickPayment = cardsAllowed && multipleMethods;
  const methodFailed = cardsAllowed && methodError;
  const [showExtraCash, setShowExtraCash] = useState(false);
  const [showTip, setShowTip] = useState(false);
  const [showPromo, setShowPromo] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const contactField = useRef<TextInput>(null);
  const scroll = useRef<ScrollView>(null);
  const keyboardVisible = useKeyboardVisible();
  const [footerHeight, setFooterHeight] = useState(200);
  const sectionY = useRef({ address: 0, contact: 0, allergy: 0, cash: 0, timing: 0 });
  const scrollTo = (section: keyof typeof sectionY.current) => {
    scroll.current?.scrollTo({ y: Math.max(0, sectionY.current[section] - 14), animated: false });
    if (section === 'contact') contactField.current?.focus();
  };
  const availability = useCheckoutAvailability(restaurantId, address?.id ?? null, canSchedule);
  const restaurant = availability.restaurant;
  const cashUnavailable = restaurant?.acceptsCash === false && payment?.kind === 'cash';
  const isStore = !!restaurant && restaurant.verticalId !== 'food';
  const checkoutKey = useCart(s => s.checkoutKey);
  const [findingReceipt, setFindingReceipt] = useState(false);
  const receiptInFlight = useRef(false);
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null);
  const [tipEgp, setTipEgp] = useState(0);
  const [placing, setPlacing] = useState(false);
  const placementInFlight = useRef(false);
  const [checkoutMetrics] = useState(() => createCheckoutMetrics(newCheckoutId));
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const kitchenNotes = useCart(s => s.kitchenNotes);
  const orderWideAllergens = useCart(s => s.aggregateAllergens);
  const allergyReviewRequired = useCart(s => s.allergyReviewRequired);
  const setKitchenDraft = useCart(s => s.setKitchenDraft);
  // Drop-off chip and free-text driver note (gate code, "ring twice"), threaded to
  // db.orders.submitCheckout(). Both belong to the address they were written for, so
  // switching addresses starts them empty instead of sending the old ones along.
  const [dropoffDraft, setDropoffDraft] = useState<DropoffDraft>(EMPTY_DROPOFF_DRAFT);
  const dropoffAddressId = address?.id ?? null;
  const { preference: dropoffPreference, note: dropoffNote } = dropoffForAddress(
    dropoffDraft,
    dropoffAddressId,
    getVisibleChips(address?.kind).map(chip => chip.value),
  );
  const setDropoffPreference = (preference: DropoffPreference | null) =>
    setDropoffDraft(draft => editDropoff(draft, dropoffAddressId, { preference }));
  const setDropoffNote = (note: string) =>
    setDropoffDraft(draft => editDropoff(draft, dropoffAddressId, { note }));
  const [cashTenderInput, setCashTenderInput] = useState('');
  const [editedContactPhone, setEditedContactPhone] = useState<string | null>(null);
  const [scheduledFor, setScheduledFor] = useState<number | null>(null);
  const [rejectedSlot, setRejectedSlot] = useState<number | null>(null);
  // Guest consent gate. A guest reaches checkout via startAsGuest() without ever
  // seeing the consent sentence a signed-in user accepts, so we require an
  // explicit tick here before the order can be placed. Signed-in users already
  // accepted the current Terms via the app-open consent checkpoint.
  const isGuest = !isSignedIn || sessionPhone === 'guest';
  // The session can hydrate after direct navigation or a restart. An explicit edit,
  // including clearing the field, always takes precedence over the signed-in phone.
  const contactPhone = editedContactPhone ?? (!isGuest && isPrefillablePhone(sessionPhone) ? sessionPhone : '');
  const [guestConsent, setGuestConsent] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [quote, setQuote] = useState<(CheckoutQuote & { key: string; etaMinutes: number | null }) | null>(null);
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [reviewRequired, setReviewRequired] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  // Track the delivery-fee quote lifecycle so we never show — or let the user
  // commit to — a total the server won't honor. place_order recomputes the fee
  // from zone rules server-side (client p_delivery_fee is ignored), so only a
  // resolved quote guarantees the previewed total equals the door charge.
  const [quoteState, setQuoteState] = useState<'loading' | 'ok' | 'failed'>('loading');
  // Separate from quoteState on purpose. A fee quote succeeding says nothing
  // about the service area — quote_delivery_fee never reads distance — so
  // "priced" and "deliverable" are two different answers and need two states.
  const [outOfRange, setOutOfRange] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const walletOwner = useWalletOwner();
  const promoRequest = useRef(0);
  const [applied, setPromoApplied] = useState<{ code: string; discount: number; owner: typeof walletOwner } | null>(null);
  const promoApplied = applied?.owner === walletOwner ? applied : null;
  const [promoError, setPromoError] = useState<'invalid' | 'unavailable' | null>(null);
  const [promoChecking, setPromoChecking] = useState(false);
  useEffect(() => {
    setPromoInput('');
    setPromoApplied(null);
    setPromoError(null);
    setPromoChecking(false);
    return () => { promoRequest.current++; };
  }, [walletOwner]);
  const promoCode = promoApplied?.code;
  const quoteKey = JSON.stringify([restaurantId, address?.id, subtotal, tipEgp, promoCode, quoteRevision]);
  const currentQuote = quote?.key === quoteKey ? quote : null;
  // The backend input and analytics use this fail-closed value, not only the
  // visibility of the timing controls. A hidden control must never leave a
  // stale scheduled timestamp capable of reaching place_order.
  const effectiveScheduledFor = canSchedule ? scheduledFor : null;

  useEffect(() => {
    track('checkout_opened', { subtotal, itemCount: lines.length });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A usable contact number needs at least 8 digits (handles +20 / spaces).
  const phoneValid = phoneDigits(contactPhone).length >= 8;

  const openNow = !!restaurant && effectiveIsOpen(restaurant);
  const asapSelected = openNow && scheduledFor === null;
  const scheduleSlots = useMemo(() => (availability.slots ?? []).filter(slot => slot.available).map(slot => slot.deliveryAt), [availability.slots]);
  const noSlotsLabel = emptyDeliverySlotsLabel(!!address, availability.slotsComplete, availability.slots);
  const slotLabels = useMemo(() => deliveryTimeLabels(scheduleSlots, locale), [scheduleSlots, locale]);
  const timingConfirmed = (effectiveScheduledFor === null || rejectedSlot !== effectiveScheduledFor)
    && checkoutTimeAvailable(restaurant, effectiveScheduledFor, scheduleSlots);
  function chooseDeliveryTime(at: number | null) {
    selection();
    setScheduledFor(at);
    setRejectedSlot(null);
    setPaymentError(null);
  }

  const aggregateAllergens = useMemo(
    () => checkoutAllergens(lines, orderWideAllergens, kitchenNoteTranslations),
    [lines, orderWideAllergens],
  );
  const itemAllergens = useMemo(() => checkoutAllergens(lines, [], kitchenNoteTranslations), [lines]);

  useFocusEffect(useCallback(() => {
    const request = new AbortController();
    setAddressRead(null);
    if (selectedAddressId) {
      readWithDeadline(() => db.user.listAddresses(), request.signal).then(all => {
        if (!request.signal.aborted) setAddressRead({ id: selectedAddressId, value: all.find(a => a.id === selectedAddressId) ?? null, failed: false });
      }).catch(() => {
        if (!request.signal.aborted) setAddressRead({ id: selectedAddressId, value: null, failed: true });
      });
    }
    return () => request.abort();
  }, [selectedAddressId, addressRevision]));

  // Only read saved methods when the customer
  // can pay by card. Cancel stale requests after leaving the picker.
  useFocusEffect(useCallback(() => {
    if (!cardsAllowed) return;
    let active = true;
    setPayment(null);
    setMethodFailed(false);
    readWithDeadline(() => db.user.listPaymentMethods()).then(methods => {
      if (!active) return;
      setCanPickPayment(methods.length > 1);
      setPayment(methods.find(m => m.isDefault) ?? methods[0] ?? CASH_ON_DELIVERY_METHOD);
    }).catch(() => {
      if (active) setMethodFailed(true);
    });
    return () => { active = false; };
  }, [methodRevision, cardsAllowed]));

  // Re-quote every input that contributes to the amount the customer accepts.
  useEffect(() => {
    if (!restaurantId || !address) return;
    const request = new AbortController();
    setQuoteState('loading');
    // A priced basket and a deliverable address are independent checks.
    readWithDeadline(() => Promise.all([
      db.orders.quoteCheckout(restaurantId, address.id, subtotal, tipEgp, promoCode),
      db.orders.checkDeliveryFeasibility(restaurantId, address.id),
    ]), request.signal)
      .then(([fresh, feasibility]) => {
        if (request.signal.aborted) return;
        setQuote({ ...fresh, key: quoteKey, etaMinutes: feasibility.inRange ? feasibility.etaMinutes : null });
        if (promoCode && fresh.discountEgp === 0) {
          setPromoApplied(null);
          setPromoError('invalid');
        }
        setQuoteState('ok');
        setOutOfRange(!feasibility.inRange);
        track('service_area_checked', {
          result: feasibility.inRange ? 'in_area' : 'out_of_area',
        });
      })
      .catch(() => {
        if (request.signal.aborted) return;
        setQuote(null);
        setQuoteState('failed');
        // A connectivity failure must prompt a retry. Only a verified radius
        // rejection should tell a customer their address is outside the area.
        setOutOfRange(false);
        track('service_area_checked', { result: 'failed' });
      });
    return () => request.abort();
  }, [restaurantId, address, subtotal, tipEgp, promoCode, quoteKey]);

  const deliveryFee = currentQuote?.deliveryFeeEgp ?? restaurant?.deliveryFeeEgp ?? 0;
  const serviceFee = currentQuote?.serviceFeeEgp ?? 0;
  const smallOrderFee = currentQuote?.smallOrderFeeEgp ?? 0;
  const discount = currentQuote?.discountEgp ?? 0;
  const total = currentQuote?.totalEgp ?? subtotal + tipEgp + deliveryFee;
  const cashTender: CashTender =
    payment?.kind === 'cash'
      ? cashTenderForTotal(cashTenderInput, total)
      : { kind: 'none' };
  const cashTenderInvalid = !!currentQuote && cashTender.kind === 'invalid';
  const cashOptions = changeOptions(total).map(String);
  // A new tip or promotion may move the offered notes past the chosen tender.
  // Keep the customer's original amount visible and editable in that case.
  const useCustomCash = showExtraCash || (!!cashTenderInput && !cashOptions.includes(cashTenderInput));
  const effectiveDropoffNote = composeDriverDropoffNote(dropoffNote, cashTender);

  // Include equal-price substitutions, edited addresses (even with the same ID)
  // and non-price instructions. Only the digest is persisted alongside the key.
  const request = JSON.stringify([
    restaurantId, lines, address, currentQuote?.totalEgp, tipEgp, deliveryFee, payment?.kind, promoCode,
    kitchenNotes, aggregateAllergens, dropoffPreference, effectiveDropoffNote, effectiveScheduledFor,
    toLatinDigits(contactPhone.trim()),
  ]);
  const latestRequest = useRef(request);
  latestRequest.current = request;
  const currentSnapshot = () => address && currentQuote
    ? checkoutSnapshot(address.id, currentQuote.totalEgp, request) : null;
  const draftUnchanged = () => {
    const cart = useCart.getState();
    return latestRequest.current === request && cart.lines === lines && !cart.allergyReviewRequired &&
      cart.kitchenNotes === kitchenNotes && cart.aggregateAllergens === orderWideAllergens &&
      useSession.getState().selectedAddressId === address?.id;
  };

  const finishOrder = (key: string, id: string, snapshot: CheckoutSnapshot | null, celebrate = false) => {
    const result = useCart.getState().resolveCheckout(key, draftUnchanged() ? snapshot : null);
    if (result === 'obsolete') return;
    if (result === 'preserved') {
      showAlert(t('checkout.title'), t('checkout.recoveredDraft'), [
        { text: t('checkout.viewReceipt'), style: 'cancel', onPress: () => router.replace(`/order/${id}`) },
      ]);
      return;
    }
    router.replace(celebrate ? `/order/${id}?celebrate=1` : `/order/${id}`);
  };

  const findReceipt = async (key: string, retrying = false): Promise<'found' | 'missing' | 'unknown'> => {
    if (receiptInFlight.current) return 'unknown';
    receiptInFlight.current = true;
    setFindingReceipt(true);
    setReceiptMessage(null);
    try {
      const receipt = await lookupCheckoutReceipt(() => db.orders.findCheckoutReceipt(key));
      if (useCart.getState().checkoutKey !== key) return 'unknown';
      if (receipt.status === 'found') {
        finishOrder(key, receipt.id, await currentSnapshot());
      } else if (receipt.status === 'unknown') {
        setReceiptMessage(t('checkout.receiptUnavailable'));
      } else if (!retrying) {
        setReceiptMessage(t('checkout.receiptMissing'));
      }
      return receipt.status;
    } finally {
      receiptInFlight.current = false;
      setFindingReceipt(false);
    }
  };

  // ASAP feasibility uses this address, the kitchen's current prep time and the dispatch buffer.
  const selectedTime = effectiveScheduledFor === null ? undefined : slotLabels.get(effectiveScheduledFor);
  const etaMinutes = currentQuote?.etaMinutes;
  let deliveryTitle: string | null = null;
  if (timingConfirmed && address && selectedTime) {
    deliveryTitle = t('checkout.selectedDeliveryTime', { time: selectedTime });
  } else if (timingConfirmed && effectiveScheduledFor === null && typeof etaMinutes === 'number' && etaMinutes > 0) {
    deliveryTitle = t('checkout.estimatedDelivery', { minutes: formatNumber(etaMinutes, locale) });
  }

  const applyPromo = async (input: string) => {
    const code = input.trim().toUpperCase();
    if (!code || promoChecking || promoApplied || placing || !walletOwner.current()) return;
    const request = ++promoRequest.current;
    const active = () => request === promoRequest.current && walletOwner.current();
    setShowPromo(true);
    setPromoChecking(true);
    setPromoError(null);
    try {
      const value = await readWithDeadline(() => db.orders.validatePromo(code, subtotal));
      if (!active()) return;
      if (value > 0) {
        success();
        setPromoApplied({ code, discount: value, owner: walletOwner });
        setPromoInput('');
        track('promo_applied', { discount: value });
      } else {
        setPromoError('invalid');
        track('promo_rejected');
      }
    } catch {
      if (active()) setPromoError('unavailable');
    } finally {
      if (active()) setPromoChecking(false);
    }
  };

  const isCard = payment?.kind === 'card' || payment?.kind === 'apple_pay';

  const reviewUpdatedOrder = async () => {
    if (!restaurant || reviewing) return;
    setReviewing(true);
    try {
      const prepared = await readWithDeadline(() => prepareReorder(
        restaurant.id, lines, async () => (await db.menus.forRestaurant(restaurant.id)).items,
      ));
      if (useCart.getState().lines !== lines) return;
      if (prepared.allGone) {
        showAlert(t('orders.reorderChangesTitle'), t('orders.reorderAllGone'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('orders.reorderOpenMenu'), onPress: () => router.push(`/restaurant/${restaurant.id}`) },
        ]);
        return;
      }
      const accept = () => {
        const cart = useCart.getState();
        if (cart.lines !== lines) return;
        cart.loadFromOrder({
          restaurantId: restaurant.id, restaurantName: restaurant.name, lines: prepared.lines,
          kitchenNotes: cart.kitchenNotes, aggregateAllergens: cart.aggregateAllergens,
          allergyReviewRequired: cart.allergyReviewRequired,
        }, cart.checkoutKey);
        setQuoteRevision(n => n + 1);
        setReviewRequired(false);
        setPaymentError(null);
      };
      if (prepared.changes.length) {
        showAlert(t('orders.reorderChangesTitle'),
          describeReorderChanges(prepared.changes, t, amount => formatEgp(amount, locale)), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('checkout.reviewChanges'), onPress: accept },
          ]);
      } else {
        accept();
      }
    } catch {
      setPaymentError(t('orders.reorderCheckFailed'));
    } finally {
      setReviewing(false);
    }
  };

  const place = async () => {
    if (
      !restaurant ||
      !address ||
      !payment || cashUnavailable || invalidQuantity || !currentQuote || currentQuote.belowMinimum || outOfRange ||
      quoteState !== 'ok' || !timingConfirmed || reviewRequired || allergyReviewRequired || placing || receiptInFlight.current || promoChecking ||
      lines.length === 0 ||
      !phoneValid ||
      cashTenderInvalid
    ) {
      return;
    }
    // A guest must explicitly accept the Terms/Privacy before ordering.
    if ((isGuest && !guestConsent) || placementInFlight.current) return;
    placementInFlight.current = true;
    const attemptId = checkoutMetrics.begin();
    setPlacing(true);
    // Remember the order once place_order commits: if anything AFTER that throws
    // (card-intent open, a read-back hiccup), the order already exists on the
    // server and re-tapping would dedup on the same idempotency key — so we must
    // route to the real order rather than show an error and strand the customer
    // on a basket that no longer matches what was placed.
    let placedOrderId: string | null = null;
    let idempotencyKey: string | null = null;
    let snapshot: CheckoutSnapshot | null = null;
    try {
      // Never submit over an unverified order. Even a negative lookup can
      // race a commit, so the next POST still uses the original key.
      if (checkoutKey) {
        const result = await findReceipt(checkoutKey, true);
        if (result === 'unknown') setPaymentError(t('checkout.receiptUnavailable'));
        if (result !== 'missing') return;
      }
      snapshot = await currentSnapshot();
      if (!draftUnchanged() || useCart.getState().checkoutKey !== checkoutKey) throw new Error('CART_CHANGED');
      idempotencyKey = await useCart.getState().reserveCheckoutKey(lines, snapshot);
      const draft = useCart.getState();
      if (!draftUnchanged() || draft.checkoutKey !== idempotencyKey) {
        throw new Error('CART_CHANGED');
      }
      const alerts = checkoutAllergens(lines, draft.aggregateAllergens, kitchenNoteTranslations);
      const order = await db.orders.submitCheckout({
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        items: lines,
        address,
        payment: { kind: payment.kind, label: payment.label },
        tipEgp,
        deliveryFeeEgp: deliveryFee,
        expectedTotalEgp: total,
        taxRate: 0,
        kitchenNotes: draft.kitchenNotes.trim() || undefined,
        dropoffPreference: dropoffPreference ?? undefined,
        dropoffNote: effectiveDropoffNote || undefined,
        aggregateAllergens: alerts.length ? alerts : undefined,
        scheduledFor: effectiveScheduledFor ?? undefined,
        promoCode: promoApplied?.code,
        customerPhone: toLatinDigits(contactPhone.trim()),
        idempotencyKey,
      });
      placedOrderId = order.id;
      track('order_placed', {
        attempt_id: attemptId,
        service: restaurant?.verticalId ?? 'food',
        orderId: order.id,
        total: order.totalEgp,
        payment: payment.kind,
        scheduled: !!effectiveScheduledFor,
        promo: !!promoApplied,
        cashChangeRequested: cashTender.kind === 'valid' && cashTender.changeEgp > 0,
      });

      // [P05-E] Retention marker: this order follows at least one DELIVERED
      // order — the customer came back after a completed first experience.
      // Deliberately not "second placed order": a placed-then-cancelled first
      // order proves nothing about the product. Fire-and-forget; the redirect
      // must never wait on an analytics lookup, and a network failure here
      // just means one lost event.
      void db.orders
        .list()
        .then((prior) => {
          const delivered = prior.filter(
            (o) => o.id !== order.id && o.status === 'delivered',
          ).length;
          if (delivered >= 1) track('second_order', { priorDelivered: delivered });
        })
        .catch(() => {});

      // Card payment: open Paymob hosted checkout. The order stays 'pending'
      // (and hidden from the merchant) until the HMAC-verified webhook flips it
      // to 'paid'. COD orders skip this entirely and go straight to tracking.
      if (isCard) {
        const intent = await db.orders.startCardPayment(order.id);
        if (intent?.checkoutUrl) {
          // Keep the final external-navigation sink fail-closed as well as the
          // repository boundary: mocks or a future repository must not turn a
          // payment response into an arbitrary browser navigation.
          if (!isTrustedPaymobCheckoutUrl(intent.checkoutUrl)) {
            throw new Error('Payment checkout URL was not trusted');
          }
          // Opens the secure hosted checkout; card data never touches the app.
          await WebBrowser.openBrowserAsync(intent.checkoutUrl);
          // On return we route to tracking; the webhook confirms payment
          // out-of-band, so the tracking screen reflects the real status.
        }
      }

      success();
      finishOrder(idempotencyKey, order.id, snapshot, true);
    } catch (e) {
      captureError(e, { where: 'checkout.place', placedOrderId });
      if (placedOrderId && idempotencyKey) {
        finishOrder(idempotencyKey, placedOrderId, snapshot);
      } else {
        const key = customerErrorKey(e, 'placeOrder');
        if (key === 'error.placeOrderFailed' && idempotencyKey && await findReceipt(idempotencyKey) === 'found') return;
        // A known first-attempt business rejection did not create an order.
        // A prior timeout remains unresolved even if the retry is rejected.
        if (!checkoutKey && idempotencyKey && key !== 'error.placeOrderFailed' && key !== 'error.authRequired') {
          useCart.getState().releaseCheckoutKey(idempotencyKey);
        }
        checkoutMetrics.rejected(e);
        setPaymentError(t(independent && key === 'error.merchantClosed' ? 'purchase.unavailable'
          : isStore && key === 'error.outOfRange' ? 'checkout.storeOutOfRange' : key));
        if (['error.merchantClosed', 'purchase.unavailable', 'checkout.slotUnavailable', 'checkout.slotTooSoon',
          'checkout.slotRouteUnverified', 'checkout.schedulingDisabled', 'error.outOfRange'].includes(key)) {
          setRejectedSlot(effectiveScheduledFor);
          availability.retry();
        }
        if (key === 'error.addressNotFound') setAddressRevision(n => n + 1);
        if (['error.orderSelectionChanged', 'error.orderPriceChanged', 'error.modifierInvalid', 'error.modifierSelection',
          'error.itemNotFound', 'error.itemUnavailable', 'error.belowMinOrder'].includes(key)) setReviewRequired(true);
      }
    } finally {
      placementInFlight.current = false;
      setPlacing(false);
    }
  };

  const addrText =
    address?.kind === 'hotel'
      ? `${address.hotelName ?? t('address.hotel')} · ${t('address.room')} ${address.roomNumber ?? '-'}`
      : address?.kind === 'street'
        ? `${address.streetText ?? t('address.title')}`
        : address?.kind === 'beach_pin'
          ? `${t('address.beachPin')} · ${address.beachName ?? ''}`
          : t('address.chooseAddress');

  const handoffText = address?.kind === 'street'
    ? [address.building, address.apartment, address.landmark].filter(Boolean).join(' · ') : '';
  const missingSection = !invalidQuantity && !cashUnavailable && address && !outOfRange && !reviewRequired && currentQuote && !currentQuote.belowMinimum
    ? !phoneValid ? 'contact' : allergyReviewRequired ? 'allergy' : cashTenderInvalid ? 'cash'
      : availability.checked && !timingConfirmed ? 'timing' : null
    : null;
  const nextLabel = missingSection === 'contact' ? t('checkout.needPhone')
    : missingSection === 'allergy' ? t('checkout.orderAllergies')
    : missingSection === 'cash' ? t('checkout.cashChangeTitle') : t('checkout.timing');
  const placeDisabled = placing || findingReceipt || !timingConfirmed || allergyReviewRequired || invalidQuantity || cashUnavailable ||
    !address || !payment || lines.length === 0 || !phoneValid || cashTenderInvalid ||
    quoteState !== 'ok' || !currentQuote || currentQuote.belowMinimum || reviewRequired ||
    promoChecking || outOfRange || (isGuest && !guestConsent);
  // Keep the opaque panel under consent, payment explanations and recovery actions.
  const floatAction = !independent && !keyboardVisible && Platform.OS === 'ios' && !isGuest && !isCard && !paymentError && !placeDisabled;

  // A restored checkout can outlive the shift that accepted it. Keep receipt
  // lookup ahead of the form, even if hours cannot be read or the venue closed.
  const recovery = (
    <>
      {restaurantId && !availability.checked && <Text style={dir.text}>{t('common.loading')}</Text>}
      {availability.checked && !timingConfirmed && (
        <View testID="checkout-timing-recovery" onLayout={e => { sectionY.current.timing = e.nativeEvent.layout.y; }} style={styles.card} accessibilityRole="alert">
          <Text style={[styles.cardTitle, dir.text]}>{effectiveScheduledFor !== null
            ? t('checkout.slotUnavailable')
            : t(restaurant ? availabilityLabel(restaurant) : 'restaurant.availabilityUnknown')}</Text>
          {!!restaurant?.availability?.nextOpenAt && <Text style={dir.text}>{t('restaurant.reopensAt', {
            time: cairoTime(restaurant.availability.nextOpenAt, locale, true),
          })}</Text>}
          <Pressable accessibilityRole="button" onPress={availability.retry}>
            <IconLabel icon="refresh" style={[styles.cardTitle, dir.text]}>{t('common.retry')}</IconLabel>
          </Pressable>
        </View>
      )}
      {checkoutKey && !placing && (
        <View style={styles.card}>
          <Pressable accessibilityRole="button" disabled={findingReceipt} onPress={() => { if (!placementInFlight.current) void findReceipt(checkoutKey); }}>
            <IconLabel icon="orderReceipt" style={[styles.cardTitle, dir.text]}>{t('checkout.findReceipt')}</IconLabel>
          </Pressable>
          {receiptMessage && <Text accessibilityRole="alert" style={dir.text}>{receiptMessage}</Text>}
        </View>
      )}
    </>
  );
  const header = (
    <View style={[styles.head, dir.row, { paddingTop: insets.top + 12 }]}>
      <BackButton />
      <Text style={styles.title}>{t('checkout.title')}</Text>
      <View style={{ width: 38 }} />
    </View>
  );
  // Never replace a placement in progress, a basket review or a payment error.
  // When scheduling is enabled the customer still needs the address and slots.
  if (restaurantId && !canSchedule && !timingConfirmed && !placing && !reviewRequired && !paymentError) {
    return (
      <View style={{ flex: 1 }}>
        <ThemedStatusBar />
        {header}
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 20 }}>
          <Text style={[styles.cardTitle, dir.text]}>{t('cart.from', { name: restaurantName ?? '' })}</Text>
          {recovery}
          <PrimaryButton icon="cart" variant="secondary" label={t('tabs.cart')} onPress={() => router.replace('/(tabs)/cart')} />
        </ScrollView>
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      {header}
      <CheckoutStepper onJump={scrollTo}
        selected={!address || outOfRange ? 'address' : !phoneValid ? 'contact' : !payment || cashTenderInvalid ? 'cash' : null} />

      <ScrollView ref={scroll}
        automaticallyAdjustKeyboardInsets
        scrollIndicatorInsets={keyboardVisible ? undefined : { bottom: footerHeight }}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: keyboardVisible ? 20 : footerHeight + 20 }}>
        {recovery}
        {deliveryTitle && <CheckoutPromiseCard title={deliveryTitle} />}

        {/* Address card */}
        <View testID="checkout-delivery-address" style={styles.card}>
          <View style={[styles.cardHead, dir.row]}>
            <Text style={[styles.cardTitle, dir.text]}>{t('checkout.deliverTo')}</Text>
            <Pressable
              onPress={() => router.push('/address/picker')}
              accessibilityRole="button"
              accessibilityLabel={t('checkout.change')}
              hitSlop={10}
              style={styles.compactAction}>
              <IconLabel icon="edit" style={styles.edit}>{t('checkout.change')}</IconLabel>
            </Pressable>
          </View>
          {address ? (
            <View style={[styles.addr, dir.row]}>
              <View style={styles.pin}>
                <Icon name="location" size={26} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.hotelName, dir.text]}>{addrText}</Text>
                {!!handoffText && <Text style={[styles.handoff, dir.text]}>{handoffText}</Text>}
                <CheckoutMeetingPoint address={address} />
              </View>
            </View>
          ) : selectedAddressId ? (
            !currentAddress ? <Text style={dir.text}>{t('common.loading')}</Text> :
            <View accessibilityRole="alert">
              <Text style={dir.text}>{t(currentAddress.failed ? 'checkout.addressUnverified' : 'error.addressNotFound')}</Text>
              <Pressable accessibilityRole="button" style={styles.compactAction}
                onPress={currentAddress.failed ? () => setAddressRevision(n => n + 1) : () => router.push('/address/picker')}>
                <IconLabel icon={currentAddress.failed ? 'refresh' : 'location'} style={[styles.edit, dir.text]}>{t(currentAddress.failed ? 'common.retry' : 'address.chooseAddress')}</IconLabel>
              </Pressable>
            </View>
          ) : (
            <CheckoutAddressKinds onChange={kind => router.push(`/address/add?kind=${kind}`)} />
          )}
          {restaurant && address && quoteState === 'ok' && outOfRange && (
            <PrimaryButton variant="secondary" icon="search" label={t(isStore ? 'checkout.chooseNearbyStore' : 'checkout.chooseNearby')}
              onPress={() => router.push(serviceDestination(restaurant.verticalId))} />
          )}
        </View>

        {address && (
          <DropoffPreferenceCard
            addressKind={address.kind}
            value={dropoffPreference}
            onChange={setDropoffPreference}
          />
        )}

        {/* Phone and driver instructions stay together, separate from the kitchen. */}
        <View style={styles.card} onLayout={e => { sectionY.current.contact = e.nativeEvent.layout.y; }}>
          <IconLabel icon="phone" style={styles.cardTitle}>{t('checkout.contactTitle')}</IconLabel>
          <TextInput
            ref={contactField}
            value={contactPhone}
            onChangeText={setEditedContactPhone}
            placeholder={t('checkout.contactPlaceholder')}
            placeholderTextColor={colors.ink3}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            style={[styles.phoneInput, dir.text]}
            accessibilityLabel={t('checkout.contactTitle')}
          />
          <Text style={[styles.phoneHint, dir.text]}>{t('checkout.contactHint')}</Text>
          {address && (
            <View>
              <Pressable accessibilityRole="button" style={styles.compactAction}
                accessibilityState={{ expanded: showNote }} onPress={() => setShowNote(!showNote)}>
                <IconLabel icon="edit" style={styles.edit}>{t('checkout.dropoffNote')}</IconLabel>
              </Pressable>
              {!showNote && !!dropoffNote && <Text style={[styles.paySub, dir.text]}>{dropoffNote}</Text>}
              {showNote && <TextInput
                value={dropoffNote}
                onChangeText={setDropoffNote}
                placeholder={t('checkout.dropoffNotePlaceholder')}
                placeholderTextColor={colors.ink3}
                multiline maxLength={280}
                style={[styles.phoneInput, dir.text, { minHeight: 64 }]}
                accessibilityLabel={t('checkout.dropoffNote')}
              />}
            </View>
          )}
        </View>

        {/* Cart preview */}
        <View testID="checkout-cart-summary" style={styles.card}>
          <IconLabel icon="cart" size={22} style={styles.cardTitle}>{t('cart.from', { name: restaurantName ?? '' })}</IconLabel>
          <View style={{ marginTop: 10, gap: 12 }}>
            {lines.map((l) => (
              <View key={l.lineId} testID={`checkout-line-${l.lineId}`} style={[styles.cartLine, dir.row]}>
                <View style={styles.cartQty}>
                  <Text style={styles.cartQtyText}>{formatNumber(l.quantity, locale)}×</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.cartName, dir.text]}>{l.name}</Text>
                  {l.modifierChoices.length > 0 && (
                    <Text style={[styles.cartMods, dir.text]}>
                      {l.modifierChoices.map((c) => c.optionName).join(' · ')}
                    </Text>
                  )}
                  {!!l.notes && <Text style={[styles.cartMods, dir.text]}>{l.notes}</Text>}
                </View>
                <Text style={styles.cartPrice}>
                  {formatEgp(priceForLine(l), locale)}
                </Text>
              </View>
            ))}
          </View>
        </View>

        {canSchedule && (
          <View style={styles.card}>
            <IconLabel icon="clock" style={styles.cardTitle}>{t('checkout.timing')}</IconLabel>
            <Text style={dir.text}>{t('checkout.sharmTime')}</Text>
            <View style={styles.timingRow}>
              <Pressable
                onPress={() => chooseDeliveryTime(null)}
                accessibilityRole="radio"
                disabled={!openNow}
                accessibilityLabel={t('checkout.timingAsap')}
                accessibilityState={{ ...radioAccessibilityState(asapSelected), disabled: !openNow }}
                style={[styles.timingChipAsap, asapSelected && styles.timingChipActive, !openNow && styles.timingChipDisabled]}>
                <Icon name="bolt" size={14} color={asapSelected ? colors.onInk : colors.ink2} />
                <Text style={[styles.timingChipText, asapSelected && { color: colors.onInk }]}>
                  {t('checkout.timingAsap')}
                </Text>
              </Pressable>
              {scheduleSlots.map((slot) => {
                const isSel = scheduledFor === slot;
                return (
                  <Pressable
                    key={slot}
                    testID={`checkout-slot-${slot}`}
                    onPress={() => chooseDeliveryTime(slot)}
                    accessibilityRole="radio"
                    accessibilityLabel={slotLabels.get(slot)}
                    accessibilityState={radioAccessibilityState(isSel)}
                    style={[styles.timingChip, isSel && styles.timingChipActive]}>
                    <IconLabel icon="clock" style={[styles.timingChipText, isSel && { color: colors.onInk }]}>
                      {slotLabels.get(slot)}
                    </IconLabel>
                  </Pressable>
                );
              })}
            </View>
            {availability.slotsPending && !scheduleSlots.length && <Text style={dir.text}>{t('common.loading')}</Text>}
            {availability.checked && !availability.slotsPending && !scheduleSlots.length && (
              <View>
                <Text style={dir.text}>{t(noSlotsLabel)}</Text>
                {!!address && !availability.slotsComplete && timingConfirmed && <Pressable accessibilityRole="button" onPress={availability.retry}>
                  <IconLabel icon="refresh" style={[styles.cardTitle, dir.text]}>{t('common.retry')}</IconLabel>
                </Pressable>}
              </View>
            )}
            {scheduledFor !== null && timingConfirmed && (
              <View style={styles.scheduledLineRow}>
                <Icon name="calendar" size={15} color={colors.sea} />
                <Text style={styles.scheduledLine}>
                  {t('checkout.scheduledFor', { time: slotLabels.get(scheduledFor) ?? '' })}
                </Text>
              </View>
            )}
          </View>
        )}

        {/* Kitchen briefing */}
        <KitchenBriefing
          independent={independent}
          isGrocery={restaurant?.verticalId === 'grocery'}
          allergens={aggregateAllergens}
          notes={kitchenNotes}
          onChangeNotes={value => setKitchenDraft(lines, { kitchenNotes: value })}
        />
        <View testID="checkout-order-allergies" onLayout={e => { sectionY.current.allergy = e.nativeEvent.layout.y; }} style={styles.card}>
          <Text accessibilityRole="header" style={[styles.cardTitle, dir.text]}>{t('checkout.orderAllergies')}</Text>
          <AllergyChipRow selected={aggregateAllergens} onChange={value => {
            if (itemAllergens.some(key => !value.includes(key))) {
              showAlert(t('checkout.orderAllergies'), t('checkout.editItemAllergy'), [
                { text: t('common.cancel'), style: 'cancel' },
                { text: t('tabs.cart'), onPress: () => router.push('/(tabs)/cart') },
              ]);
              return;
            }
            // Toggling a different chip must not promote a line warning to
            // the whole order. It should disappear when that line is removed.
            setKitchenDraft(lines, { aggregateAllergens: value.filter(key =>
              !itemAllergens.includes(key) || orderWideAllergens.includes(key)) });
          }} />
          {allergyReviewRequired && (
            <View>
              <Text style={dir.text}>{t('checkout.restoreAllergiesReview')}</Text>
              <Pressable accessibilityRole="button" style={styles.compactAction}
                onPress={() => setKitchenDraft(lines, { allergyReviewRequired: false })}>
                <IconLabel icon="check" style={[styles.cardTitle, dir.text]}>{t('checkout.confirmAllergies')}</IconLabel>
              </Pressable>
            </View>
          )}
        </View>

        {/* Payment card */}
        <View style={styles.card} onLayout={e => { sectionY.current.cash = e.nativeEvent.layout.y; }}>
          <View style={[styles.cardHead, dir.row]}>
            <Text style={styles.cardTitle}>{t('checkout.payWith')}</Text>
            {showCurrencyPicker && (
              <Pressable
                onPress={() => setCurrencyOpen((o) => !o)}
                accessibilityRole="button"
                accessibilityLabel={t('checkout.changeCurrency')}
                accessibilityState={{ expanded: currencyOpen }}
                style={styles.compactAction}>
                <View style={styles.currencyChip}>
                  <Text style={styles.currencyText}>{currency}</Text>
                  <Icon name="transfer" size={13} color={colors.sea} />
                </View>
              </Pressable>
            )}
          </View>
          {showCurrencyPicker && currencyOpen && (
            <View style={styles.currencyRow}>
              {ALL_CURRENCIES.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => {
                    selection();
                    setCurrency(c);
                    setCurrencyOpen(false);
                  }}
                  accessibilityRole="radio"
                  accessibilityLabel={c}
                  accessibilityState={radioAccessibilityState(currency === c)}
                  style={[styles.curBtn, currency === c && styles.curBtnActive]}>
                  <IconLabel icon={currency === c ? 'radioOn' : 'radioOff'} style={[styles.curBtnText, currency === c && { color: colors.onInk }]}>{c}</IconLabel>
                </Pressable>
              ))}
            </View>
          )}
          {cashUnavailable && !canPickPayment ? (
            <Text accessibilityRole="alert" style={[styles.paySub, dir.text]}>{t('checkout.cashUnavailable')}</Text>
          ) : methodFailed ? (
            <View accessibilityRole="alert">
              <Text style={[styles.paySub, dir.text]}>{t('common.error')}</Text>
              <PrimaryButton icon="refresh" variant="secondary" label={t('common.retry')} onPress={() => setMethodRevision(n => n + 1)} />
            </View>
          ) : !payment ? <Text style={[styles.paySub, dir.text]}>{t('common.loading')}</Text>
          : !canPickPayment ? (
            <View testID="checkout-payment" style={[styles.payChosen, dir.row]}>
              <Icon name={payment.kind === 'cash' ? 'creditBalance' : paymentIconName(payment.kind)} size={30} appearance="artwork" />
              <Text style={[styles.payLabel, dir.text, { flex: 1 }]}>
                {payment.kind === 'cash' && currentQuote
                  ? t('checkout.cashDue', { amount: formatEgp(total, locale) }) : localizedPayment(t, payment).label}
              </Text>
            </View>
          ) : <Pressable
            testID="checkout-payment"
            onPress={() => router.push('/payment/picker')}
            accessibilityRole="button"
            accessibilityLabel={`${t('checkout.payWith')}: ${payment ? localizedPayment(t, payment).label : t('checkout.choosePayment')}`}
            style={[styles.payChosen, dir.row]}>
            <View style={styles.payIcon}>
              <Icon name={paymentIconName(payment?.kind)} size={22} color={colors.ink} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.payLabel}>
                {payment ? localizedPayment(t, payment).label : t('checkout.choosePayment')}
              </Text>
              <Text style={styles.paySub}>{payment ? localizedPayment(t, payment).subline : ''}</Text>
            </View>
            <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={20} color={colors.ink3} />
          </Pressable>}
          {!cashUnavailable && payment?.kind === 'cash' && currentQuote && (
            <View style={styles.cashChange}>
              <Text style={[styles.cashChangeTitle, dir.text]}>
                {t('checkout.cashChangeTitle')}
              </Text>
              <View style={[styles.tipRow, dir.row]}>
                {['', ...cashOptions, 'other'].map(option => {
                  const other = option === 'other';
                  const active = other ? useCustomCash : !useCustomCash && cashTenderInput === option;
                  const label = other ? t('checkout.cashOther') : option ? formatEgp(Number(option), locale) : t('checkout.cashExact');
                  return (
                    <Pressable key={option} accessibilityRole="radio" accessibilityLabel={label}
                      accessibilityState={radioAccessibilityState(active)} style={[styles.tipBtn, active && styles.tipBtnActive]}
                      onPress={() => { setShowExtraCash(other); setCashTenderInput(other ? '' : option); }}>
                      <Text style={[styles.tipText, active && { color: colors.onInk }]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {useCustomCash && <TextInput
                value={cashTenderInput}
                onChangeText={setCashTenderInput}
                keyboardType="number-pad"
                inputMode="numeric"
                maxLength={12}
                placeholder={t('checkout.cashChangePlaceholder')}
                placeholderTextColor={colors.ink3}
                accessibilityLabel={t('checkout.cashChangeTitle')}
                style={[styles.cashChangeInput, dir.text, { marginTop: 8 }]}
              />}
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.cashChangeHint, cashTenderInvalid && styles.cashChangeError, dir.text]}>
                {cashTenderInvalid
                  ? t('checkout.cashChangeInvalid', { amount: formatEgp(total, locale) })
                  : cashTender.kind === 'valid' && cashTender.changeEgp > 0
                    ? t('checkout.changeDue', { amount: formatEgp(cashTender.changeEgp, locale) })
                    : t('checkout.cashChangeHint')}
              </Text>
            </View>
          )}
        </View>

        {/* Tip card */}
        <View style={styles.card}>
          <Pressable style={[styles.compactAction, styles.cardHead, dir.row]} accessibilityRole="button" accessibilityState={{ expanded: showTip }}
            onPress={() => setShowTip(!showTip)}>
            <IconLabel icon="tip" style={styles.cardTitle}>{t('checkout.tip')}{tipEgp > 0 ? ' · ' + formatEgp(tipEgp, locale) : ''}</IconLabel>
            <Icon name={showTip ? 'remove' : 'add'} size={18} />
          </Pressable>
          {showTip && <View style={[styles.tipRow, dir.row]}>
            {[0, 10, 20, 50].map((amt) => (
              <Pressable
                key={amt}
                onPress={() => {
                  selection();
                  setTipEgp(amt);
                }}
                accessibilityRole="radio"
                accessibilityLabel={amt === 0 ? t('checkout.tipNone') : formatEgp(amt, locale)}
                accessibilityState={radioAccessibilityState(tipEgp === amt)}
                style={[styles.tipBtn, tipEgp === amt && styles.tipBtnActive]}>
                <IconLabel icon={tipEgp === amt ? 'radioOn' : 'radioOff'} style={[styles.tipText, tipEgp === amt && { color: colors.onInk }]}>
                  {amt === 0 ? t('checkout.tipNone') : formatEgp(amt, locale)}
                </IconLabel>
              </Pressable>
            ))}
          </View>}
        </View>

        {/* Promo code */}
        <View style={styles.card}>
          <Pressable style={[styles.compactAction, styles.cardHead, dir.row]} accessibilityRole="button" accessibilityState={{ expanded: showPromo || !!promoApplied }}
            disabled={!!promoApplied} onPress={() => setShowPromo(!showPromo)}>
            <IconLabel icon="promo" size={26} appearance="artwork" style={styles.cardTitle}>{t('checkout.promoTitle')}</IconLabel>
            {!promoApplied && <Icon name={showPromo ? 'remove' : 'add'} size={18} />}
          </Pressable>
          {!promoApplied && <RewardCodes onApply={applyPromo} disabled={promoChecking || placing} />}
          {promoApplied ? (
            <View style={[styles.promoApplied, dir.row]}>
              <IconLabel icon="check" style={styles.promoAppliedText}>
                {rewardLabel(promoApplied.code)} · −{formatEgp(currentQuote?.discountEgp ?? promoApplied.discount, locale)}
              </IconLabel>
              <Pressable
                onPress={() => {
                  if (placing) return;
                  selection();
                  setPromoApplied(null);
                  setPromoInput('');
                }}
                hitSlop={14}
                accessibilityRole="button"
                accessibilityLabel={t('checkout.promoRemove')}>
                <IconLabel icon="close" style={styles.promoRemove}>{t('checkout.promoRemove')}</IconLabel>
              </Pressable>
            </View>
          ) : showPromo && (
            <>
              <View style={[styles.promoRow, dir.row]}>
                <TextInput
                  value={promoInput}
                  editable={!promoChecking && !placing}
                  onChangeText={(v) => {
                    setPromoInput(v);
                    setPromoError(null);
                  }}
                  placeholder={t('checkout.promoPlaceholder')}
                  placeholderTextColor={colors.ink3}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  style={[styles.promoInput, dir.text]}
                  accessibilityLabel={t('checkout.promoTitle')}
                  onSubmitEditing={() => void applyPromo(promoInput)}
                  returnKeyType="done"
                />
                <Pressable
                  onPress={() => void applyPromo(promoInput)}
                  disabled={!promoInput.trim() || promoChecking}
                  accessibilityRole="button"
                  accessibilityLabel={t('checkout.promoApply')}
                  style={[
                    styles.promoBtn,
                    (!promoInput.trim() || promoChecking) && { opacity: 0.4 },
                  ]}>
                  <IconLabel icon="check" style={styles.promoBtnText}>
                    {promoChecking ? '…' : t('checkout.promoApply')}
                  </IconLabel>
                </Pressable>
              </View>
              {promoError && (
                <Text accessibilityLiveRegion="polite" style={styles.promoErr}>
                  {t(promoError === 'invalid' ? 'checkout.promoInvalid' : 'checkout.promoUnavailable')}
                </Text>
              )}
            </>
          )}
        </View>

        {/* Totals */}
        <View style={styles.card}>
          <View style={[styles.totRow, dir.row]}>
            <Text style={styles.totLabel}>{t('checkout.subtotal')}</Text>
            <Text style={styles.totVal}>{formatEgp(subtotal, locale)}</Text>
          </View>
          <View style={[styles.totRow, dir.row]}>
            <Text style={styles.totLabel}>{t('checkout.delivery')}</Text>
            <Text style={[styles.totVal, deliveryFee === 0 && { color: colors.green }]}>
              {!currentQuote ? '—' : deliveryFee === 0 ? t('checkout.deliveryFree') : formatEgp(deliveryFee, locale)}
            </Text>
          </View>
          {smallOrderFee > 0 && (
            <View style={[styles.totRow, dir.row]}>
              <Text style={styles.totLabel}>{t('checkout.smallOrderFee')}</Text>
              <Text style={styles.totVal}>{formatEgp(smallOrderFee, locale)}</Text>
            </View>
          )}
          {serviceFee > 0 && (
            <View style={[styles.totRow, dir.row]}>
              <Text style={styles.totLabel}>{t('checkout.serviceFee')}</Text>
              <Text style={styles.totVal}>{formatEgp(serviceFee, locale)}</Text>
            </View>
          )}
          {discount > 0 && (
            <View style={[styles.totRow, dir.row]}>
              <Text style={[styles.totLabel, { color: colors.green }]}>
                {t('checkout.discount', { code: rewardLabel(promoApplied?.code ?? '') })}
              </Text>
              <Text style={[styles.totVal, { color: colors.green }]}>−{formatEgp(discount, locale)}</Text>
            </View>
          )}
          {tipEgp > 0 && (
            <View style={[styles.totRow, dir.row]}>
              <Text style={styles.totLabel}>{t('checkout.tip')}</Text>
              <Text style={styles.totVal}>{formatEgp(tipEgp, locale)}</Text>
            </View>
          )}
          <View style={[styles.totRow, styles.totTotal, dir.row]}>
            <Text style={styles.totTotalLabel}>{t('checkout.total')}</Text>
            <Text style={styles.totTotalVal}>{currentQuote ? formatEgp(total, locale) : '—'}</Text>
          </View>
          {currentQuote && currency !== 'EGP' &&
            (() => {
              const resolved = resolveCheckoutRate(currency);
              if (!resolved) return <Text style={styles.conv}>{t('checkout.rateUnavailable')}</Text>;
              const amount = formatCurrencyAtRate(total, currency, resolved.rate, locale);
              const rate = fxRateLineAtRate(currency, resolved.rate, locale) ?? '';
              return <Text style={styles.conv}>{t('checkout.conversion', { amount, rate })}</Text>;
            })()}
        </View>
        {keyboardVisible && renderFooter()}
      </ScrollView>
      {!keyboardVisible && renderFooter()}
    </View>
  );

  function renderFooter() {
    return (
      <View pointerEvents={floatAction ? 'box-none' : 'auto'}
        onLayout={keyboardVisible ? undefined : e => setFooterHeight(e.nativeEvent.layout.height)}
        style={[styles.bottom, keyboardVisible ? styles.inlineFooter : styles.fixedFooter,
          floatAction && styles.floating, { paddingBottom: keyboardVisible ? 12 : 12 + insets.bottom }]}>
        {invalidQuantity && (
          <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/cart')}>
            <IconLabel icon="cart" style={styles.cardHint}>{t('cart.quantityLimit')} · {t('tabs.cart')}</IconLabel>
          </Pressable>
        )}
        {cashUnavailable && restaurant && (
          <Pressable accessibilityRole="button" onPress={() => router.push(serviceDestination(restaurant.verticalId))}>
            <IconLabel icon="warning" style={styles.cardHint}>{t('checkout.cashUnavailable')}</IconLabel>
          </Pressable>
        )}
        {paymentError && (
          <View testID="checkout-placement-error" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.payErr}>
            <Text style={styles.payErrText}>{paymentError}</Text>
          </View>
        )}
        {/* Block placement until the delivery fee is confirmed, so the button total
            always equals what the server charges at the door. */}
        {address && quoteState === 'failed' && (
          <Pressable
            onPress={() => setQuoteRevision(n => n + 1)}
            accessibilityRole="button"
            accessibilityLabel={t('checkout.feeRetry')}>
            <IconLabel icon="refresh" style={styles.cardHint}>{t('checkout.feeRetry')}</IconLabel>
          </Pressable>
        )}
        {/* Out of range: say so HERE rather than letting place_order raise
            OUT_OF_RANGE after the tap. Reuses the same string the post-submit
            error maps to, so the customer reads one consistent explanation
            whichever path surfaces it — and it is already in all five locales. */}
        {address && quoteState === 'ok' && outOfRange && (
          <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.payErr}>
            <Text style={styles.payErrText}>{t(isStore ? 'checkout.storeOutOfRange' : 'error.outOfRange')}</Text>
          </View>
        )}
        {currentQuote?.belowMinimum && (
          <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/cart')}>
            <IconLabel icon="cart" style={styles.cardHint}>{t('checkout.minOrderShort', { amount: formatEgp(currentQuote.minimumOrderEgp - subtotal, locale) })} · {t('tabs.cart')}</IconLabel>
          </Pressable>
        )}
        {reviewRequired && (
          <Pressable accessibilityRole="button" disabled={reviewing} onPress={reviewUpdatedOrder}>
            <IconLabel icon="orderReceipt" style={styles.edit}>{reviewing ? t('common.loading') : t('checkout.reviewChanges')}</IconLabel>
          </Pressable>
        )}
        {isCard && (
          <Text style={styles.cardHint}>{t('checkout.cardHint')}</Text>
        )}

        {isGuest && (
          <Pressable
            onPress={() => {
              selection();
              setGuestConsent((v) => !v);
            }}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: guestConsent }}
            accessibilityLabel={t('checkout.consent')}
            style={[styles.consentRow, dir.row]}>
            <View style={[styles.consentBox, guestConsent && styles.consentBoxOn]}>
              {guestConsent && <Icon name="check" size={14} color={colors.onAccent} />}
            </View>
            <Text style={[styles.consentText, dir.text]}>
              {t('checkout.consent')}{' '}
              <Text
                style={styles.consentLink}
                onPress={() => openLegal(LEGAL_URLS.terms)}
                accessibilityRole="link"
                accessibilityLabel={t('legal.terms')}>
                {t('legal.terms')}
              </Text>
              {' · '}
              <Text
                style={styles.consentLink}
                onPress={() => openLegal(LEGAL_URLS.privacy)}
                accessibilityRole="link"
                accessibilityLabel={t('legal.privacy')}>
                {t('legal.privacy')}
              </Text>
            </Text>
          </Pressable>
        )}
        {missingSection && !placing && !findingReceipt && (
          <Pressable accessibilityRole="button" onPress={() => scrollTo(missingSection)}
            style={[styles.compactAction, { alignItems: 'center' }]}>
            <IconLabel icon="edit" style={styles.edit}>{nextLabel}</IconLabel>
          </Pressable>
        )}
        {!selectedAddressId && !placing && !findingReceipt ? (
          <PrimaryButton variant="floating" icon="location" label={t('address.chooseAddress')} onPress={() => router.push('/address/picker')} />
        ) : methodFailed ? (
          <PrimaryButton variant="floating" icon="refresh" label={t('common.retry')} onPress={() => setMethodRevision(n => n + 1)} />
        ) : <PrimaryButton
          variant="floating"
          icon={isCard ? 'card' : 'orderReceipt'}
          testID="checkout-place-order"
          label={
            placing
              ? t('checkout.placing')
              : !currentQuote ? t(quoteState === 'loading' && address ? 'checkout.confirming' : 'checkout.title') : isCard
              ? t('checkout.payCard', { amount: formatEgp(total, locale) })
              : t('checkout.place', { amount: formatEgp(total, locale) })
          }
          onPress={place}
          loading={placing}
          disabled={placeDisabled}
        />}
      </View>
    );
  }
}

function paymentIconName(kind?: PaymentMethod['kind']): IconName {
  switch (kind) {
    case 'cash':
      return 'cash';
    case 'vodafone_cash':
      return 'wallet';
    case 'instapay':
      return 'transfer';
    case 'fawry':
      return 'receipt';
    case 'card':
    case 'apple_pay':
      return 'card';
    default:
      return 'chevronForward';
  }
}

const useStyles = makeStyles((colors) => ({
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  title: { flexShrink: 1, textAlign: 'center', fontSize: font.sizes['5xl'], fontWeight: font.weights.extrabold, color: colors.ink, letterSpacing: -0.4 },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    padding: 14,
    marginBottom: 12,
    ...shadow.soft,
  },
  cardHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  cardTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  edit: { fontSize: font.sizes.md, color: colors.sea, fontWeight: font.weights.bold },
  compactAction: { minHeight: 44, justifyContent: 'center' },
  addr: { flexDirection: 'row', gap: 12 },
  pin: { width: 38, height: 38, borderRadius: 11, backgroundColor: colors.sand, alignItems: 'center', justifyContent: 'center' },
  hotelName: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  handoff: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 2 },
  cartLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cartQty: { backgroundColor: colors.sand, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  cartQtyText: { fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.ink },
  cartName: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.semibold },
  cartMods: { fontSize: font.sizes.sm, color: colors.ink2, marginTop: 2 },
  cartPrice: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink },
  currencyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.seaSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  currencyText: { color: colors.sea, fontSize: font.sizes.md, fontWeight: font.weights.bold },
  currencyRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginBottom: 10 },
  curBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.bgSoft,
  },
  curBtnActive: { backgroundColor: colors.ink },
  curBtnText: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
  payChosen: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.bgSoft,
  },
  payIcon: { width: 28, alignItems: 'center' },
  payLabel: { fontSize: font.sizes.xl, color: colors.ink, fontWeight: font.weights.bold },
  paySub: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 2 },
  cashChange: {
    borderTopWidth: 1,
    borderTopColor: colors.line,
    marginTop: 12,
    paddingTop: 12,
  },
  cashChangeTitle: {
    color: colors.ink,
    fontSize: font.sizes.lg,
    fontWeight: font.weights.bold,
    marginBottom: 8,
  },
  cashChangeInput: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.bgSoft,
    color: colors.ink,
    fontSize: font.sizes.lg,
    paddingHorizontal: 14,
  },
  cashChangeHint: {
    color: colors.ink3,
    fontSize: font.sizes.sm,
    marginTop: 6,
  },
  cashChangeError: { color: colors.red },
  chev: { fontSize: 22, color: colors.ink3 },
  timingRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: 10 },
  timingChip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.bgSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  timingChipAsap: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.bgSoft,
    borderWidth: 1,
    borderColor: colors.line,
  },
  timingChipDisabled: { opacity: 0.55 },
  timingChipActive: { backgroundColor: colors.ink, borderColor: colors.ink },
  timingChipText: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  scheduledLineRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  scheduledLine: {
    fontSize: font.sizes.lg,
    color: colors.sea,
    fontWeight: font.weights.bold,
  },
  tipRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  tipBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  tipBtnActive: { backgroundColor: colors.ink, borderColor: colors.ink },
  tipText: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  totRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
  totLabel: { fontSize: font.sizes.lg, color: colors.ink2 },
  totVal: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.semibold },
  totTotal: {
    borderTopWidth: 1,
    borderTopColor: colors.line,
    borderStyle: 'dashed',
    marginTop: 8,
    paddingTop: 12,
  },
  totTotalLabel: { fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  totTotalVal: { fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  conv: { marginTop: 8, fontSize: font.sizes.md, color: colors.sea },
  floating: { borderTopWidth: 0, backgroundColor: 'transparent' },
  fixedFooter: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  inlineFooter: { marginHorizontal: -16, marginTop: 12 },
  bottom: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  cardHint: {
    fontSize: font.sizes.sm,
    color: colors.ink3,
    textAlign: 'center',
    marginBottom: 8,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 12,
    paddingHorizontal: 2,
  },
  consentBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.line2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  consentBoxOn: { backgroundColor: colors.sea, borderColor: colors.sea },
  consentText: { flex: 1, fontSize: font.sizes.md, color: colors.ink2, lineHeight: 18 },
  consentLink: { color: colors.sea, fontWeight: font.weights.semibold },
  payErr: {
    backgroundColor: colors.redSoft,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  payErrText: {
    color: colors.red,
    fontSize: font.sizes.sm,
  },
  promoRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  promoInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.bgSoft,
    paddingHorizontal: 12,
    height: 44,
    fontSize: font.sizes.lg,
    color: colors.ink,
  },
  phoneInput: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.bgSoft,
    paddingHorizontal: 12,
    height: 46,
    fontSize: font.sizes.lg,
    color: colors.ink,
  },
  phoneHint: { marginTop: 8, fontSize: font.sizes.sm, color: colors.ink3 },
  promoBtn: {
    paddingHorizontal: 16,
    height: 44,
    borderRadius: radius.lg,
    backgroundColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promoBtnText: { color: colors.onInk, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  promoErr: { marginTop: 8, color: colors.red, fontSize: font.sizes.md },
  promoApplied: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.greenSoft,
    borderWidth: 1,
    borderColor: colors.green,
    borderRadius: radius.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  promoAppliedText: { color: colors.green, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  promoRemove: { color: colors.ink2, fontSize: font.sizes.md, fontWeight: font.weights.semibold },
}));
