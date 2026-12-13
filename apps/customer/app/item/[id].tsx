import { IconLabel } from '../../src/components/IconLabel';
import { effectiveIsOpen, availabilityLabel, cairoTime } from '../../src/lib/openHours';
import { scheduledOrdersEnabled } from '../../src/lib/scheduledOrders';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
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
import { nextMenuStockRead, unavailableStockChoices } from '../../src/lib/menuStockRefresh';
import {
  type AllergyKey,
  type CartItemModifierChoice,
  type MenuItem,
  type Restaurant,
} from '../../src/data/types';
import { useCart, wouldReplaceBasket } from '../../src/store/cart';
import { kitchenNoteTranslations, useT } from '../../src/i18n';
import { choiceForOption, customizationAllergyConflicts, editableLineNote, kitchenLineNote, lineAllergens, removedIngredients, validModifierCount } from '../../src/lib/itemCustomization';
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
  const colors = useThemeColors();
  const styles = useStyles();
  const { id, lineId } = useLocalSearchParams<{ id: string; lineId?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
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
  const [hoursRetry, setHoursRetry] = useState(0);
  const restaurantId = item?.restaurantId;
  useEffect(() => {
    if (!restaurantId) return;
    let current = true;
    db.restaurants.get(restaurantId).then(fresh => {
      if (!current) return;
      setRestaurant(fresh);
      setLoadError(!fresh);
    }).catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [restaurantId, hoursRetry, reloadKey]);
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

  useEffect(() => {
    db.user.getMe()
      .then((u) => {
        const profile = u.allergyProfile ?? [];
        setProfileAllergies(profile);
        // Edit mode: prefer the saved line's allergens. Fresh add: seed from profile.
        if (!editingLine) setAllergies(profile);
      })
      .catch(() => {
        // Allergy-profile seeding is best-effort; the picker still works without it.
      });
  }, [editingLine]);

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
  const requiredOk = item.modifiers.every(
    (m) => validModifierCount(m, choices.filter(c => c.modifierId === m.id).length),
  );

  const conflicts = customizationAllergyConflicts(item, choices, allergies);
  const hasConflict = conflicts.length > 0;
  // Acknowledgment applies only to these choices and warnings for this dish.
  const conflictKey = JSON.stringify([item.id, choices.map(c => [c.optionId, c.quantity ?? 1]), conflicts]);
  const blocked = hasConflict && acknowledgedConflict !== conflictKey;

  const restaurantOpen = effectiveIsOpen(restaurant);
  const venueBlocksAdd = !isEditing && !restaurantOpen && restaurant.availability !== null && !scheduledOrdersEnabled();

  const saveLine = (replaceBasket = false) => {
    if (submitLock.current || stockStale || stockChanged || venueBlocksAdd || !item.isAvailable || !requiredOk || blocked) return;
    submitLock.current = true;

    const payload = {
      quantity: qty,
      modifierChoices: choices,
      notes: kitchenLineNote(removedIngredients(item.modifiers, choices), allergies, notes, t),
      customerNote: notes.trim(),
      allergens: allergies.length > 0 ? allergies : undefined,
    };
    if (isEditing && lineId) {
      updateLine(lineId, { ...payload, name: item.name, basePriceEgp: item.priceEgp });
    } else {
      const result = addToCart({
        itemId: item.id,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        name: item.name,
        basePriceEgp: item.priceEgp,
        image: item.image,
        ...payload,
      }, { replaceBasket });
      if (result === 'needs_replace') {
        // The basket changed to another restaurant after the check in onSubmit.
        submitLock.current = false;
        confirmReplaceBasket();
        return;
      }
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

  // A basket holds one restaurant. Adding from another one replaces it, so ask
  // first and keep the basket unless the customer chooses to replace it.
  const confirmReplaceBasket = () => {
    const cart = useCart.getState();
    const venueName = (name: string) => locale === 'ar' ? '\u2068' + name + '\u2069' : name;
    showAlert(
      t('orders.reorderReplaceTitle'),
      t('orders.reorderReplaceBody', {
        current: venueName(cart.restaurantName ?? ''),
        next: venueName(restaurant.name),
      }),
      [
        { text: t('orders.reorderKeep'), style: 'cancel' },
        { text: t('orders.reorderReplace'), style: 'destructive', onPress: () => saveLine(true) },
      ],
    );
  };

  const onSubmit = () => {
    if (!isEditing && wouldReplaceBasket(useCart.getState(), restaurant.id)) {
      confirmReplaceBasket();
      return;
    }
    if (editingLine) {
      const { changes } = checkReorder([editingLine], [item]);
      if (changes.length) {
        showAlert(t('orders.reorderChangesTitle'), describeReorderChanges(changes, t, amount => formatEgp(amount, locale)), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('item.updateLine', { amount: formatEgp(linePrice, locale) }), onPress: () => saveLine() },
        ]);
        return;
      }
    }
    saveLine();
  };

  return (
    <View style={{ flex: 1 }}>
      <StatusBar style="light" />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
        <View style={styles.hero}>
          {item.image ? (
            <Image source={{ uri: item.image }} style={{ width: '100%', height: '100%' }} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgSoft }}>
              <Icon name={restaurant.verticalId === 'pharmacy' ? 'pill' : restaurant.verticalId === 'grocery' ? 'basket' : 'mealReady'} size={48} color={colors.ink3} />
            </View>
          )}
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0)']}
            style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 110 }}
          />
          <View style={[styles.navWrap, dir.row, { top: insets.top + 6 }]}>
            <BackButton tint="light" onPress={goBack} />
            <Pressable
              onPress={() => {
                tap();
                toggleSaved();
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t(isSaved ? 'saved.removeItem' : 'saved.saveItem')}
              accessibilityState={{ selected: isSaved }}
              style={styles.saveBtn}>
              <Icon name="favorite" active={isSaved} size={22} color={colors.onAccent} />
            </Pressable>
          </View>
        </View>
        <View style={styles.body}>
          <Text style={[styles.name, dir.text]}>{item.name}</Text>
          <Text style={[styles.desc, dir.text]}>{item.description}</Text>
          <View style={[styles.metaRow, dir.row]}>
            <Text style={[styles.price, dir.text]}>{formatEgp(item.priceEgp, locale)}</Text>
            {item.unit && <Text style={[styles.unit, dir.text]}>/ {item.unit}</Text>}
            {item.flags.map((f) => (
              <FlagBadge key={f} flag={f} />
            ))}
          </View>

          {/* The detail screen is the last surface before add-to-cart, so it
              carries the full condition rather than just the badge: the
              customer needs to know they must produce a prescription AT THE
              DOOR, while they can still decide not to order. */}
          {item.requiresPrescription && (
            <View style={[styles.rxNotice, { alignItems: dir.alignStart }]} accessibilityRole="alert">
              <RxBadge />
              <Text style={[styles.rxNoticeText, dir.text]}>{t('item.rxNote')}</Text>
            </View>
          )}

          {item.modifiers.map((m) => (
            <ModifierGroup
              key={m.id}
              modifier={m}
              quantities={sel[m.id] ?? new Map()}
              onSetQuantity={(optionId, count) => setSel(previous => {
                const current = previous[m.id];
                if (!current?.has(optionId)) return previous;
                return { ...previous, [m.id]: new Map(current).set(optionId, count) };
              })}
              onToggle={(optionId) => toggleOption(m.id, optionId, m.maxSelect)}
            />
          ))}

          <View style={styles.allergyWrap}>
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
                  {allergies.length === 0
                    ? t('allergy.summaryNone')
                    : allergies.map((a) => t(`allergy.${a}`)).join(' · ')}
                </Text>
              </View>
              <Icon name={allergyOpen ? 'chevronDown' : dir.isRtl ? 'chevronBack' : 'chevronForward'} size={20} color={colors.ink2} />
            </Pressable>
            {allergyOpen && (
              <View style={{ marginTop: 12 }}>
                <Text style={[styles.allergySub, dir.text]}>{t('item.allergiesSubtitle')}</Text>
                <View style={{ marginTop: 10 }}>
                  <AllergyChipRow
                    selected={allergies}
                    onChange={setAllergies}
                    conflictWith={conflicts}
                  />
                </View>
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
              placeholder={t('item.notesPlaceholder')}
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t('item.specialInstructions')}
              multiline
              style={[styles.notes, dir.text]}
            />
          </View>

          <View style={[styles.qtyRow, dir.row]}>
            <Text style={[styles.qtyLabel, dir.text]}>{t('item.quantity')}</Text>
            <QuantityStepper value={qty} onChange={setQty} min={1} max={20} />
          </View>
        </View>
      </ScrollView>

      <View style={[styles.bottom, { paddingBottom: 24 + insets.bottom }]}>
        {!restaurantOpen && (
          <View style={{ paddingBottom: 8 }}>
            <Text style={[styles.qtyLabel, dir.text]}>{t(availabilityLabel(restaurant))}</Text>
            {!!restaurant.availability?.nextOpenAt && <Text style={dir.text}>{t('restaurant.reopensAt', {
              time: cairoTime(restaurant.availability.nextOpenAt, locale, true),
            })}</Text>}
            {restaurant.availability === null && <Pressable accessibilityRole="button" onPress={() => setHoursRetry(n => n + 1)}><IconLabel icon="refresh" style={styles.editLink}>{t('common.retry')}</IconLabel></Pressable>}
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
          testID={isEditing ? 'item-update-cart' : 'item-add-to-cart'}
          icon={venueBlocksAdd || !item.isAvailable ? 'warning' : isConfirmingAdd ? 'check' : isEditing ? 'edit' : 'cart'}
          label={
            venueBlocksAdd ? t(availabilityLabel(restaurant)) : !item.isAvailable ? t('saved.unavailable') : isConfirmingAdd
              ? t('item.added')
              : isEditing
              ? t('item.updateLine', { amount: formatEgp(linePrice, locale) })
              : t('item.addToCart', { amount: formatEgp(linePrice, locale) })
          }
          onPress={onSubmit}
          disabled={stockStale || stockChanged || venueBlocksAdd || !item.isAvailable || !requiredOk || blocked || isConfirmingAdd}
          style={isConfirmingAdd ? styles.addConfirmation : undefined}
        />
      </View>
    </View>
  );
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
  hero: { height: 280, backgroundColor: colors.inkDeep, position: 'relative' },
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
  saveBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    // Same scrim treatment as BackButton tint="light" so it stays legible on
    // any food photo.
    backgroundColor: 'rgba(0,0,0,0.35)',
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
  addConfirmation: { opacity: 1 },
}));
