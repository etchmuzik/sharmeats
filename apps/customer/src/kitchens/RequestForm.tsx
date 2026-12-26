import { useDirection } from '../lib/direction';
import { useCallback, useRef, useState } from 'react';
import { View, type TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import { cairoLocalToIso, kitchens, type KitchenProvider, type MealBatch } from '../data/kitchens';
import { submitKitchenRequest, type KitchenDraft, type KitchenResult } from '../data/kitchens/submit';
import { track } from '../lib/analytics';
import { KitchenDateField } from './KitchenDateField';
import { kitchenPrice } from './price';
import { Action, Field, KitchenText, useKitchenStyles } from './Controls';
import { useKitchenCopy, type KitchenLabel } from './copy';

export function customerKitchenError(error: unknown): KitchenLabel {
  const message = typeof error === 'object' && error !== null && 'message' in error
    ? String(error.message).toUpperCase() : '';
  if (/CUTOFF|BATCH_EXPIRED/.test(message)) return 'expired';
  if (/SERVICE_IN_PAST/.test(message)) return 'dates';
  if (/INVALID_QUANTITY/.test(message)) return 'quantityError';
  if (/CAPACITY|SOLD_OUT|UNAVAILABLE|PORTIONS|TOO_LATE|OVERLAP|CONFLICT|INVALID_BOOKING_TRANSITION|BOOKING_NOT_FOUND|EXPIRED|CLOSED/.test(message)) return 'stale';
  return 'submitError';
}

function wholeNumber(text: string, max: number) {
  const digits = text.trim().replace(/[٠-٩۰-۹]/g, value => String(value.charCodeAt(0) % 16));
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : null;
}

interface Props {
  provider: KitchenProvider;
  batch?: MealBatch;
  onSent: (result: KitchenResult, current: boolean) => void;
  onClose: () => void;
  refresh: () => void;
}

export function RequestForm({ provider, batch, onSent, onClose, refresh }: Props) {
  const { locale, label } = useKitchenCopy();
  const s = useKitchenStyles();
  const dir = useDirection();
  const [quantity, setQuantity] = useState('1');
  const [guests, setGuests] = useState('');
  const [hours, setHours] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [location, setLocation] = useState('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState<KitchenLabel | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const locationInput = useRef<TextInput>(null);
  const addressError = batch ? 'mealAddressError' : 'chefAddressError';
  // The original form may have been replaced by a different chef, batch, or
  // tab while a request was in flight. A later focus is a new visit as well.
  const visit = useRef(0);
  useFocusEffect(useCallback(() => () => { visit.current++; }, []));
  const portions = batch ? wholeNumber(quantity, Math.min(500, batch.portions_left)) : null;

  async function send() {
    if (inFlight.current) return;
    setError(null);
    if (!location.trim()) {
      locationInput.current?.focus();
      return setError(addressError);
    }
    const common = { location: location.trim(), details: details.trim() };
    let request: KitchenDraft;
    if (batch) {
      if (Date.parse(batch.cutoff_at) <= Date.now()) return setError('expired');
      if (!portions) return setError('quantityError');
      request = { batch_id: batch.id, quantity: portions, ...common };
    } else {
      const serviceAt = cairoLocalToIso(date, time);
      if (!serviceAt || Date.parse(serviceAt) <= Date.now()) return setError('dates');
      const duration = wholeNumber(hours, 24);
      const party = wholeNumber(guests, 200);
      if (!party) return setError('guestsError');
      if (!duration) return setError('hoursError');
      request = { provider_id: provider.id, service_at: serviceAt, hours: duration, guests: party, ...common };
    }
    inFlight.current = true;
    const started = visit.current;
    setBusy(true);
    try {
      const { userId } = await db.auth.ensureSession();
      const result = await submitKitchenRequest(userId, request, kitchens);
      try { track('kitchen_request_sent', { service: batch ? 'meals' : 'chef' }); }
      catch { /* Analytics cannot turn a confirmed booking into a failed submission. */ }
      onSent(result, started === visit.current);
    } catch (e) {
      setError(customerKitchenError(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <View style={s.stack}>
    {batch ? <Field label={label('quantity')} value={quantity} onChangeText={setQuantity}
      keyboardType="number-pad" maxLength={3} editable={!busy} /> : <>
      <KitchenDateField label={label('date')} value={date} onChangeText={setDate} editable={!busy} />
      <Field label={label('time')} value={time} placeholder="HH:MM" autoCapitalize="none"
        onChangeText={setTime} maxLength={5} editable={!busy} />
      <Field label={label('guests')} value={guests} onChangeText={setGuests}
        keyboardType="number-pad" maxLength={3} editable={!busy} />
      <Field label={label('hours')} value={hours} onChangeText={setHours}
        keyboardType="number-pad" maxLength={2} editable={!busy} />
    </>}
    <Field label={label(batch ? 'location' : 'chefLocation')} inputRef={locationInput} value={location}
      error={error === addressError ? label(addressError) : undefined}
      onChangeText={value => { setLocation(value); if (error === addressError) setError(null); }}
      maxLength={500} editable={!busy} />
    <Field label={label(batch ? 'mealNotes' : 'chefNotes')} value={details} onChangeText={setDetails}
      maxLength={2000} multiline editable={!busy} />
    <KitchenText kind="muted">{label('contactHint')}</KitchenText>
    {!!batch && portions !== null && <KitchenText>{label('total')} · {kitchenPrice(portions * batch.price_egp, locale)}</KitchenText>}
    <KitchenText kind="muted">{label(batch ? 'mealTerms' : 'chefTerms')}</KitchenText>
    {error && error !== addressError && <KitchenText kind="error">{label(error)}</KitchenText>}
    {(error === 'expired' || error === 'stale') && <Action icon="refresh" label={label('refresh')} onPress={refresh} secondary />}
    <Action icon="send" label={label(batch ? 'sendMeal' : 'sendChef')} disabled={busy} onPress={() => void send()} />
    <Action icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} label={label('back')} disabled={busy} onPress={onClose} secondary />
  </View>;
}
