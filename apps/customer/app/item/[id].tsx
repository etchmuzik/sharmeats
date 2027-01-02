import { isIndependentPurchase } from '../../src/lib/independentPurchase';
import { IconLabel } from '../../src/components/IconLabel';
import { effectiveIsOpen, restaurantStatus, cairoTime } from '../../src/lib/openHours';
import { scheduledOrdersEnabled } from '../../src/lib/scheduledOrders';
import { CARD_PAYMENTS_ENABLED } from '../../src/lib/payments';
import { MAX_LINE_QUANTITY, wouldExceedLineQuantity } from '../../src/lib/cartQuantity';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { GlassControl } from '../../src/components/GlassSurface';
import { FlagBadge } from '../../src/components/FlagBadge';
import { RxBadge } from '../../src/components/RxBadge';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { QuantityStepper } from '../../src/components/QuantityStepper';
import { AllergyChipRow } from '../../src/components/AllergyChipRow';
import { useOrderAlert } from '../../src/components/OrderAlert';
import { checkReorder, describeReorderChanges } from '../../src/lib/reorderCheck';
import { ModifierGroup } from '../../src/components/ModifierGroup';
import { font, radius } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { Icon } from '../../src/components/Icon';
import { LinearGradient } from 'expo-linear-gradient';
import { db } from '../../src/data';
import { useMenuStockRefresh } from '../../src/lib/useMenuStockRefresh';
import { useKeyboardVisible } from '../../src/lib/useKeyboardVisible';
import { isItemOrderable, menuStockPollMs, nextMenuStockRead, unavailableStockChoices } from '../../src/lib/menuStockRefresh';
import {
  type AllergyKey,
  type CartItemModifierChoice,
  type MenuItem,
  type Restaurant,
} from '../../src/data/types';
import { dishCaption } from '../../src/lib/dishIllustrations';
import { MenuPhoto } from '../../src/components/MenuPhoto';
import { firstIncompleteGroup } from '../../src/lib/menuDiscovery';
import { sameBasket, useCart, wouldReplaceBasket } from '../../src/store/cart';
import { kitchenNoteTranslations, useT } from '../../src/i18n';
import { choiceForOption, customizationAllergyConflicts, editableLineNote, kitchenLineNote, lineAllergens, removedIngredients } from '../../src/lib/itemCustomization';
import { formatEgp } from '../../src/lib/format';
import { success, tap } from '../../src/haptics';
import { useGoBack } from '../../src/lib/navigation';
import { useDirection } from '../../src/lib/direction';
import { track } from '../../src/lib/analytics';
import { useFavoriteItem } from '../../src/lib/favorites';
import { itemSubmissionFeedback } from '../../src/lib/itemSubmissionFeedback';
import { useSession } from '../../src/store/session';

interface SelectionMap {
  // Each selected option carries its number of servings per meal.
  [modifierId: string]: Map<string, number>;
}

export default function ItemModal() {
  const owner = useSession(s => s.favoriteIdentityVersion);
  const { id, lineId } = useLocalSearchParams<{ id: string; lineId?: string }>();
  return <ItemDraft key={JSON.stringify([owner, id, lineId])} />;
}

function ItemDraft() {
  const colors = useThemeColors();
  const styles = useStyles();
  const { id, lineId, source } = useLocalSearchParams<{ id: string; lineId?: string; source?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const [actionHeight, setActionHeight] = useState(92 + insets.bottom);
  const t = useT();
  const showAlert = useOrderAlert();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const addToCart = useCart((s) => s.add);
  const updateLine = useCart((s) => s.updateLine);
  const editingLine = useCart((s) =>
    lineId ? s.lines.find((l) => l.lineId === lineId) ?? null : null,
  );
  const isEditing = !!editingLine;
  const existingVenue = useCart(s => s.restaurantId);
  const basketAllergies = useCart(s => s.aggregateAllergens);
  const bodyY = useRef(0);
  const form = useRef<ScrollView>(null);
  const groupPositions = useRef(new Map<string, number>());
  const allergyY = useRef(0);
  const modifiedAllergies = useRef(false);
  const latestDraft = useRef('');
  const [profileStatus, setProfileStatus] = useState<'loading' | 'manual' | 'ready'>('loading');
  const [profileRetry, setProfileRetry] = useState(0);

  const [item, setItem] = useState<MenuItem | null>(null);
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  // Saving needs the restaurant id (composite FK on the server). item.restaurantId
  // is available as soon as the item loads, so the heart works before the
  // restaurant record itself resolves.
  const { isFav: isSaved, toggle: toggleSaved } = useFavoriteItem(
    item?.id ?? '',
    item?.restaurantId ?? '',
  );
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const restaurantId = item?.restaurantId;
  // Re-read hours with stock on focus, foreground and the bounded poll.
  useMenuStockRefresh(restaurantId, reloadKey, () => db.restaurants.get(restaurantId!), fresh => {
    setRestaurant(fresh);
    setLoadError(!fresh);
    return menuStockPollMs;
  }, () => {
    setLoadError(true);
    setRestaurant(previous => previous && { ...previous, availability: null });
  });
  // Dismiss to the parent restaurant when there's no history (deep link / cold
  // launch into the item modal); otherwise just pop the modal.
  const goBack = useGoBack(
    restaurant ? (`/restaurant/${restaurant.id}` as Href) : '/(tabs)/home',
  );
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState('');
  const [sel, setSel] = useState<SelectionMap>({});
  const [allergies, setAllergies] = useState<AllergyKey[]>([]);
  const [profileAllergies, setProfileAllergies] = useState<AllergyKey[]>([]);
  const [acknowledgedConflict, setAcknowledgedConflict] = useState<string | null>(null);
  const [allergyOpen, setAllergyOpen] = useState(false);
  const [isConfirmingAdd, setIsConfirmingAdd] = useState(false);
  const submitLock = useRef(false);
  const confirmationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (confirmationTimer.current !== null) clearTimeout(confirmationTimer.current);
    };
  }, []);

  useFocusEffect(useCallback(() => {
    // Guests also have an active profile and can save allergy preferences.
    let active = true;
    setProfileStatus('loading');
    db.user.getMe().then(u => {
      if (!active) return;
      const profile = u.allergyProfile ?? [];
      setProfileAllergies(profile);
      if (!isEditing && !modifiedAllergies.current) setAllergies(profile);
      setProfileStatus('ready');
    }).catch(() => {
      if (!active) return;
      setProfileStatus('manual');
      setAllergyOpen(true);
    });
    return () => { active = false; };
  }, [isEditing, id, profileRetry]));

  const seededDraft = useRef<string | undefined>(undefined);
  const [stockStale, setStockStale] = useState(false);
  const [itemMissing, setItemMissing] = useState(false);
  const draftId = id ? [id, lineId ?? 'new'].join('/') : undefined;
  useMenuStockRefresh(draftId, reloadKey, () => db.menus.getItem(id), i => {
    setStockStale(false);
    setItemMissing(!i);
    if (!i) {
      // Customers cannot read a sold-out dish. Keep their existing form visible and disable submission.
      setItem(current => current?.id === id ? { ...current, isAvailable: false } : null);
    } else {
      setItem(i);
      if (seededDraft.current === draftId) return nextMenuStockRead([i], Date.now());
      seededDraft.current = draftId;
      if (editingLine) {
        // Edit mode: rebuild selection state from saved line.
        const initial: SelectionMap = {};
        for (const m of i.modifiers) initial[m.id] = new Map();
        for (const c of editingLine.modifierChoices) {
          const group = i.modifiers.find(m => m.id === c.modifierId);
          const option = group?.options.find(o => o.id === c.optionId && o.isAvailable !== false);
          if (group && option) {
            initial[group.id].set(option.id, choiceForOption(group, option, c.quantity).quantity ?? 1);
          }
        }
        setSel(initial);
        setQty(editingLine.quantity);
        setNotes(editableLineNote(editingLine, i.modifiers, kitchenNoteTranslations));
        setAllergies(lineAllergens(editingLine, kitchenNoteTranslations));
      } else {
        // Fresh add: seed defaults.
        const initial: SelectionMap = {};
        for (const m of i.modifiers) {
          initial[m.id] = new Map(m.options.filter(o => o.isDefault && o.isAvailable !== false).map(o => [o.id, 1]));
        }
        setSel(initial);
      }
    }
    return nextMenuStockRead(i ? [i] : [], Date.now());
  }, () => setStockStale(true));

  if (lineId && (!editingLine || editingLine.itemId !== id)) {
    return <View style={styles.loading}>
      <ThemedStatusBar />
      <Text style={styles.loadErrText}>{t('cart.updatedWhileReviewing')}</Text>
      <PrimaryButton label={t('restaurant.viewCart')} onPress={() => router.replace('/(tabs)/cart')} />
    </View>;
  }

  if ((loadError || stockStale || itemMissing) && (!item || item.id !== id || !restaurant || restaurant.id !== item.restaurantId)) {
    return (
      <View style={styles.loading}>
        <ThemedStatusBar />
        <View
          style={[
            styles.loadNav,
            dir.isRtl ? styles.loadNavRtl : styles.loadNavLtr,
            { top: insets.top + 6 },
          ]}>
          <BackButton onPress={goBack} />
        </View>
        <Text style={styles.loadErrText}>{t('common.error')}</Text>
        <Pressable
          onPress={() => {
            tap();
            setLoadError(false);
            setReloadKey((k) => k + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
          style={styles.retryBtn}>
          <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
        </Pressable>
      </View>
    );
  }

  if (!item || item.id !== id || !restaurant || restaurant.id !== item.restaurantId) {
    return (
      <View style={styles.loading}>
        <ThemedStatusBar />
        <View
          style={[
            styles.loadNav,
            dir.isRtl ? styles.loadNavRtl : styles.loadNavLtr,
            { top: insets.top + 6 },
          ]}>
          <BackButton onPress={goBack} />
        </View>
        <ActivityIndicator size="large" color={colors.ink2} />
        <Text style={styles.loadingText}>{t('common.loading')}</Text>
      </View>
    );
  }

  const toggleOption = (modifierId: string, optionId: string, maxSelect: number) => {
    setSel((prev) => {
      const cur = new Map(prev[modifierId]);
      if (cur.has(optionId)) {
        cur.delete(optionId);
      } else {
        if (maxSelect === 1) {
          cur.clear();
        } else if (cur.size >= maxSelect) {
          return prev;
        }
        cur.set(optionId, 1);
      }
      return { ...prev, [modifierId]: cur };
    });
  };

  const choices: CartItemModifierChoice[] = [];
  let extras = 0;
  for (const m of item.modifiers) {
    const selectedOpts = sel[m.id];
    for (const o of m.options) {
      if (o.isAvailable !== false && selectedOpts?.has(o.id)) {
        const choice = choiceForOption(m, o, selectedOpts.get(o.id));
        choices.push(choice);
        extras += choice.priceDeltaEgp;
      }
    }
  }
  const unavailable = unavailableStockChoices(item, sel);
  const stockChanged = unavailable.length > 0;
  const linePrice = (item.priceEgp + extras) * qty;
  const incomplete = firstIncompleteGroup(item, choices);
  const warnings = new Set(allergies);
  if (existingVenue === restaurant.id) basketAllergies.forEach(a => warnings.add(a));
  if (isEditing && !modifiedAllergies.current) profileAllergies.forEach(a => warnings.add(a));
  const conflicts = customizationAllergyConflicts(item, choices, [...warnings]);
  const hasConflict = conflicts.length > 0;
  // Acknowledgment applies only to these choices and warnings for this dish.
  const conflictKey = JSON.stringify([item.id, choices.map(c => [c.optionId, c.quantity ?? 1]), conflicts]);
  const blocked = hasConflict && acknowledgedConflict !== conflictKey;

  const orderable = isItemOrderable(item);
  const restaurantOpen = effectiveIsOpen(restaurant);
  const cannotPay = (!CARD_PAYMENTS_ENABLED || isIndependentPurchase(restaurant.id)) && restaurant.acceptsCash === false;
  const floatAction = !keyboardVisible && Platform.OS === 'ios' && restaurantOpen && !cannotPay && !stockStale && !stockChanged
    && orderable && !isConfirmingAdd && profileStatus !== 'loading';
  const venueBlocksAdd = cannotPay || (!isEditing && !restaurantOpen && !scheduledOrdersEnabled(restaurant.id));

  const statusOnButton = venueBlocksAdd && !cannotPay && !item.requiresPrescription;

  // A stock refresh can land while the customer is reviewing a price or basket prompt.
  const draft = JSON.stringify([draftId, item.name, item.priceEgp, choices, qty, notes, allergies,
    conflicts, restaurantOpen, cannotPay, stockStale, stockChanged, orderable, incomplete?.id, profileStatus]);
  latestDraft.current = draft;
  const saveLine = (snapshot: ReturnType<typeof useCart.getState>) => {
    if (submitLock.current || stockStale || stockChanged || venueBlocksAdd || !orderable ||
        incomplete || blocked || profileStatus !== 'ready') return;
    if (!sameBasket(snapshot, useCart.getState()) || latestDraft.current !== draft) {
      showAlert(t('cart.updatedWhileReviewing'));
      return;
    }
    const payload = {
      quantity: qty,
      modifierChoices: choices,
      notes: kitchenLineNote(removedIngredients(item.modifiers, choices), allergies, notes, t),
      customerNote: notes.trim(),
      allergens: allergies.length > 0 ? allergies : undefined,
    };
    if (qty > MAX_LINE_QUANTITY || (!isEditing && wouldExceedLineQuantity(snapshot.lines, {
      ...payload, itemId: item.id, restaurantId: restaurant.id, name: item.name, basePriceEgp: item.priceEgp,
    }))) {
      showAlert(t('cart.quantityLimit'));
      return;
    }
    submitLock.current = true;
    if (isEditing && lineId) {
      updateLine(lineId, { ...payload, name: item.name, basePriceEgp: item.priceEgp });
    } else {
      const added = addToCart({
        itemId: item.id,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        name: item.name,
        basePriceEgp: item.priceEgp,
        image: item.image,
        ...payload,
      }, snapshot);
      if (!added) {
        submitLock.current = false;
        showAlert(t('cart.updatedWhileReviewing'));
        return;
      }
      if (source === 'cart') track('cross_sell_added', { itemId: item.id, price: item.priceEgp });
      track('add_to_cart', {
        restaurantId: restaurant.id,
        itemId: item.id,
        priceEgp: item.priceEgp,
        qty,
      });
    }
    success();

    const feedback = itemSubmissionFeedback(isEditing);
    if (!feedback.showsConfirmation) {
      goBack();
      return;
    }

    setIsConfirmingAdd(true);
    void AccessibilityInfo.announceForAccessibility(t('item.added'));
    confirmationTimer.current = setTimeout(goBack, feedback.navigationDelayMs);
  };

  const onSubmit = () => {
    if (!orderable || venueBlocksAdd) return;
    Keyboard.dismiss();
    if (incomplete || blocked || profileStatus === 'manual') {
      const offset = incomplete ? groupPositions.current.get(incomplete.id) : allergyY.current;
      if (!incomplete) setAllergyOpen(true);
      form.current?.scrollTo({ y: Math.max(0, bodyY.current + (offset ?? 0) - insets.top), animated: true });
      return;
    }
    const snapshot = useCart.getState();
    if (!snapshot.hydrated) { showAlert(t('orders.reorderLoadingCart')); return; }
    if (!editingLine && wouldReplaceBasket(snapshot, restaurant.id)) {
      if (snapshot.checkoutKey) {
        // A missing receipt can still mean the original request is in flight.
        // Let checkout reconcile it before discarding another venue's basket.
        showAlert(t('orders.reorderPending'), undefined, [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('orders.reorderReviewCheckout'), onPress: () => router.push('/checkout') },
        ]);
        return;
      }
      const venueName = (name: string) => locale === 'ar' ? '\u2068' + name + '\u2069' : name;
      showAlert(t('orders.reorderReplaceTitle'), t('orders.reorderReplaceBody', {
        current: venueName(snapshot.restaurantName || t('cart.title')),
        next: venueName(restaurant.name),
      }), [
        { text: t('orders.reorderKeep'), style: 'cancel' },
        { text: t('orders.reorderReplace'), style: 'destructive', onPress: () => saveLine(snapshot) },
      ]);
      return;
    }
    if (editingLine) {
      const { changes } = checkReorder([editingLine], [item]);
      if (changes.length) {
        showAlert(t('orders.reorderChangesTitle'), describeReorderChanges(changes, t, amount => formatEgp(amount, locale)), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('item.updateLine', { amount: formatEgp(linePrice, locale) }), onPress: () => saveLine(snapshot) },
        ]);
        return;
      }
    }
    saveLine(snapshot);
  };

  return (
    <View style={{ flex: 1 }}>
      <StatusBar style="light" />
      <ScrollView ref={form} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        scrollIndicatorInsets={floatAction ? { bottom: actionHeight } : undefined}
        contentContainerStyle={{ paddingBottom: 16 + (floatAction ? actionHeight : 0) }}>
        <View style={styles.hero}>
          <MenuPhoto dishName={item.name} uri={item.image} restaurant={restaurant} size={96} style={{ width: '100%', height: '100%' }} />
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0)']}
            style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 110 }}
          />
          <View style={[styles.navWrap, dir.row, { top: insets.top + 6 }]}>
            <BackButton material="glass" size={44} onPress={goBack} />
            <GlassControl
              tone="dark"
              size={44}
              onPress={() => toggleSaved()}
              hitSlop={10}
              accessibilityLabel={t(isSaved ? 'saved.removeItem' : 'saved.saveItem')}
              accessibilityState={{ selected: isSaved }}>
              <Icon name="favorite" active={isSaved} size={22} color={colors.white} />
            </GlassControl>
          </View>
        </View>
        <View style={styles.body} onLayout={e => { bodyY.current = e.nativeEvent.layout.y; }}>
          <Text style={[styles.editLink, dir.text]}>{restaurant.name}</Text>
          <Text {...dir.nameProps} style={[styles.name, dir.nameText]}>{item.name}</Text>
          <Text style={[styles.desc, dir.text]}>{item.description || dishCaption(t, restaurant?.slug, item.name)}</Text>
          <View style={[styles.metaRow, dir.row]}>
            <Text style={[styles.price, dir.text]}>{formatEgp(item.priceEgp, locale)}</Text>
            {item.unit && <Text style={[styles.unit, dir.text]}>/ {item.unit}</Text>}
            {item.flags.map((f) => (
              <FlagBadge key={f} flag={f} />
            ))}
          </View>

          {item.requiresPrescription ? (
            <View style={[styles.rxNotice, { alignItems: dir.alignStart }]} accessibilityRole="alert">
              <RxBadge />
              <Text style={[styles.rxNoticeText, dir.text]}>{t('item.rxNote')}</Text>
            </View>
          ) : <>
          {item.modifiers.map((m) => (
            <View key={m.id} onLayout={e => { groupPositions.current.set(m.id, e.nativeEvent.layout.y); }}>
              <ModifierGroup
                modifier={m}
                quantities={sel[m.id] ?? new Map()}
                onSetQuantity={(optionId, count) => setSel(previous => {
                  const current = previous[m.id];
                  if (!current?.has(optionId)) return previous;
                  return { ...previous, [m.id]: new Map(current).set(optionId, count) };
                })}
                onToggle={(optionId) => toggleOption(m.id, optionId, m.maxSelect)}
              />
            </View>
          ))}

          <View style={styles.allergyWrap} onLayout={e => { allergyY.current = e.nativeEvent.layout.y; }}>
            {profileStatus === 'manual' && <>
              <Text accessibilityRole="alert" style={[styles.allergySub, dir.text]}>{t('item.profileUnavailable')}</Text>
              <PrimaryButton variant="ghost" icon="refresh" label={t('common.retry')}
                onPress={() => setProfileRetry(n => n + 1)} />
            </>}
            <Pressable
              onPress={() => {
                tap();
                setAllergyOpen((o) => !o);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('item.allergiesTitle')}
              accessibilityState={{ expanded: allergyOpen }}
              style={[styles.allergySummary, dir.row]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.modTitle, dir.text]}>{t('item.allergiesTitle')}</Text>
                <Text style={[styles.allergySummaryText, dir.text]}>
                  {profileStatus === 'loading' ? t('common.loading')
                    : profileStatus === 'manual' && !allergies.length ? t('item.reviewAllergies')
                    : allergies.length === 0
                    ? t('allergy.summaryNone')
                    : allergies.map((a) => t(`allergy.${a}`)).join(' · ')}
                </Text>
              </View>
              <Icon name={allergyOpen ? 'chevronDown' : dir.isRtl ? 'chevronBack' : 'chevronForward'} size={20} color={colors.ink2} />
            </Pressable>
            {allergyOpen && profileStatus !== 'loading' && (
              <View style={{ marginTop: 12 }}>
                <Text style={[styles.allergySub, dir.text]}>{t('item.allergiesSubtitle')}</Text>
                <View style={{ marginTop: 10 }}>
                  <AllergyChipRow
                    selected={allergies}
                    onChange={next => {
                      modifiedAllergies.current = true;
                      setAllergies(next);
                      setAcknowledgedConflict(null);
                    }}
                    conflictWith={conflicts}
                  />
                </View>
                {profileStatus === 'manual' && <PrimaryButton
                  variant="secondary" label={t('checkout.confirmAllergies')} onPress={() => setProfileStatus('ready')} />}
                <Pressable
                  onPress={() => {
                    tap();
                    router.push('/settings/allergies');
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t('item.editAllergiesInSettings')}
                  style={{ marginTop: 10 }}>
                  <IconLabel icon="edit" style={styles.editLink}>{t('item.editAllergiesInSettings')}</IconLabel>
                </Pressable>
              </View>
            )}
            {hasConflict && (
              <View style={styles.conflictBox}>
                <Text style={[styles.conflictTitle, dir.text]}>
                  {t('allergy.conflictWarning', {
                    allergens: conflicts.map((c) => t(`allergy.${c}`)).join(', '),
                  })}
                </Text>
                {blocked && (
                  <Pressable
                    onPress={() => setAcknowledgedConflict(conflictKey)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t('item.addAnyway')}>
                    <IconLabel icon={dir.isRtl ? 'chevronBack' : 'chevronForward'} style={styles.bypassLink}>{t('item.addAnyway')}</IconLabel>
                  </Pressable>
                )}
              </View>
            )}
          </View>

          <View style={styles.notesWrap}>
            <Text style={[styles.modTitle, dir.text]}>{t('item.specialInstructions')}</Text>
            <TextInput
              value={notes}
              onChangeText={setNotes}
              placeholder={t(isIndependentPurchase(restaurant.id) ? 'purchase.notes' : restaurant.verticalId === 'grocery' ? 'grocery.notes' : 'item.notesPlaceholder')}
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t('item.specialInstructions')}
              multiline
              style={[styles.notes, dir.text]}
            />
          </View>

          {qty > 1 && choices.length > 0 && (
            <Text style={[styles.allergySub, dir.text]}>{t('item.perMeal', { choices: choices.map(c => c.optionName).join(' · ') })}</Text>
          )}
          <View style={[styles.qtyRow, dir.row]}>
            <Text style={[styles.qtyLabel, dir.text]}>{t('item.quantity')}</Text>
            <QuantityStepper value={qty} onChange={setQty} min={1} max={MAX_LINE_QUANTITY} />
          </View>
          </>}
        </View>
        {keyboardVisible && renderFooter(item, restaurant)}
      </ScrollView>
      {!keyboardVisible && renderFooter(item, restaurant)}
    </View>
  );

  function renderFooter(item: MenuItem, restaurant: Restaurant) {
    return (
      <View
        pointerEvents={floatAction ? 'box-none' : 'auto'}
        onLayout={floatAction ? e => setActionHeight(e.nativeEvent.layout.height) : undefined}
        style={[styles.bottom, floatAction && styles.floating, { paddingBottom: keyboardVisible ? 12 : 24 + insets.bottom }]}>
        {!restaurantOpen && (!statusOnButton || !!restaurant.availability?.nextOpenAt || restaurant.availability === null) && (
          <View style={{ paddingBottom: 8 }}>
            {!statusOnButton && <Text style={[styles.qtyLabel, dir.text]}>{t(restaurantStatus(restaurant))}</Text>}
            {!!restaurant.availability?.nextOpenAt && <Text style={dir.text}>{t('restaurant.reopensAt', {
              time: cairoTime(restaurant.availability.nextOpenAt, locale, true),
            })}</Text>}
            {restaurant.availability === null && <Pressable accessibilityRole="button" onPress={() => setReloadKey(n => n + 1)}><IconLabel icon="refresh" style={styles.editLink}>{t('common.retry')}</IconLabel></Pressable>}
          </View>
        )}
        {stockStale && <Pressable accessibilityRole="button" onPress={() => setReloadKey(key => key + 1)}>
          <IconLabel icon="refresh" style={styles.retryText}>{t('common.error')} · {t('common.retry')}</IconLabel>
        </Pressable>}
        {stockChanged && <View>
          <Text accessibilityLiveRegion="polite" style={styles.qtyLabel}>{t('saved.unavailable')} {unavailable.map(choice => choice.name).filter(Boolean).join(', ')}</Text>
          <Pressable accessibilityRole="button" onPress={() => setSel(previous => {
            const next = Object.fromEntries(Object.entries(previous).map(([group, options]) => [group, new Map(options)]));
            for (const { groupId, optionId } of unavailable) next[groupId]?.delete(optionId);
            return next;
          })}><IconLabel icon="remove" style={styles.retryText}>{t('modifier.remove')}</IconLabel></Pressable>
        </View>}
        <PrimaryButton
          variant="floating"
          testID={isEditing ? 'item-update-cart' : 'item-add-to-cart'}
          loading={!venueBlocksAdd && orderable && profileStatus === 'loading'}
          icon={statusOnButton ? undefined : venueBlocksAdd || !orderable || blocked ? 'warning' : isConfirmingAdd ? 'check' : isEditing ? 'edit' : 'cart'}
          label={
            item.requiresPrescription ? t('item.rxUnavailable')
              : cannotPay ? t('checkout.cashUnavailable')
              : venueBlocksAdd ? t(restaurantStatus(restaurant)) : !item.isAvailable ? t('saved.unavailable')
              : incomplete ? t('item.chooseGroup', { group: incomplete.name })
              : blocked || profileStatus === 'manual' ? t('item.reviewAllergies')
              : isConfirmingAdd
              ? t('item.added')
              : isEditing
              ? t('item.updateLine', { amount: formatEgp(linePrice, locale) })
              : t('item.addToCart', { amount: formatEgp(linePrice, locale) })
          }
          onPress={onSubmit}
          disabled={stockStale || stockChanged || venueBlocksAdd || !orderable || isConfirmingAdd}
          style={isConfirmingAdd ? styles.addConfirmation : undefined}
        />
      </View>
    );
  }
}

const useStyles = makeStyles((colors) => ({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 32,
  },
  loadNav: { position: 'absolute' },
  loadNavLtr: { left: 14 },
  loadNavRtl: { right: 14 },
  loadingText: { color: colors.ink3, fontSize: font.sizes.lg },
  loadErrText: { color: colors.ink2, fontSize: font.sizes.lg, textAlign: 'center', lineHeight: 24 },
  retryBtn: {
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.ink,
  },
  retryText: { color: colors.onInk, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  hero: { height: 208, backgroundColor: colors.inkDeep, position: 'relative' },
  // Spans the hero so the back button stays left and the save heart sits right.
  navWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  body: { padding: 20 },
  name: { fontSize: 28, fontWeight: font.weights.extrabold, color: colors.ink, letterSpacing: -0.5 },
  desc: { fontSize: font.sizes.lg, color: colors.ink2, lineHeight: 22, marginTop: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, flexWrap: 'wrap' },
  price: { fontSize: font.sizes['3xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  unit: { fontSize: font.sizes.lg, color: colors.ink3, marginStart: -2 },
  rxNotice: { marginTop: 14, padding: 12, borderRadius: radius.lg, backgroundColor: colors.redSoft, gap: 8, alignItems: 'flex-start' },
  rxNoticeText: { fontSize: font.sizes.md, color: colors.ink, lineHeight: 19 },
  modGroup: { marginTop: 22 },
  modHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 },
  modTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  modReq: { fontSize: font.sizes.md, color: colors.ink2 },
  opt: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.onAccent },
  check: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  checkMark: { color: colors.onAccent, fontSize: 14, lineHeight: 14, fontWeight: '900' as const },
  optLabel: { flex: 1, fontSize: font.sizes.xl, color: colors.ink },
  optPrice: { fontSize: font.sizes.lg, color: colors.ink2, fontWeight: font.weights.bold },
  notesWrap: { marginTop: 22 },
  notes: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 14,
    fontSize: font.sizes.lg,
    color: colors.ink,
    backgroundColor: colors.surface,
    minHeight: 70,
    textAlignVertical: 'top',
  },
  qtyRow: {
    marginTop: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  qtyLabel: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  allergyWrap: { marginTop: 22 },
  allergySummary: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    gap: 12,
  },
  allergySummaryText: {
    fontSize: font.sizes.md,
    color: colors.ink2,
    marginTop: 3,
  },
  allergyHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  allergySub: {
    fontSize: font.sizes.md,
    color: colors.ink2,
    marginTop: 4,
    lineHeight: 18,
  },
  editLink: {
    fontSize: font.sizes.md,
    color: colors.sea,
    fontWeight: font.weights.bold,
  },
  conflictBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.redSoft,
    borderWidth: 1,
    borderColor: colors.red,
  },
  conflictTitle: {
    fontSize: font.sizes.lg,
    color: colors.red,
    fontWeight: font.weights.bold,
  },
  bypassLink: {
    marginTop: 6,
    fontSize: font.sizes.md,
    color: colors.red,
    fontWeight: font.weights.bold,
    textDecorationLine: 'underline',
  },
  bottom: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  floating: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    borderTopWidth: 0, backgroundColor: 'transparent',
  },
  addConfirmation: { opacity: 1 },
}));
