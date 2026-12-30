import { availableToCustomer, kitchenContactPhone, wholeNumber } from './bookingInputs';
import { useSession } from '../store/session';
import { useDirection } from '../lib/direction';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import {
  cairoLocalToIso, kitchens, type ChefRequest, type KitchenProvider, type MealBatch, type MealRequest,
} from '../data/kitchens';
import { ChefTimePicker, useChefTimes } from './ChefTimePicker';
import { chefTimeUnavailable } from './chefTimes';
import { KitchenDateField } from './KitchenDateField';
import { kitchenPrice } from './price';
import { Action, Field, KitchenText, useKitchenStyles } from './Controls';
import { useKitchenCopy, type KitchenLabel } from './copy';

export function customerKitchenError(error: unknown): KitchenLabel {
  if (chefTimeUnavailable(error)) return 'timeTaken';
  const message = typeof error === 'object' && error !== null && 'message' in error
    ? String(error.message).toUpperCase() : '';
  if (/CUTOFF|BATCH_EXPIRED/.test(message)) return 'expired';
  if (/SERVICE_IN_PAST/.test(message)) return 'dates';
  if (/INVALID_QUANTITY/.test(message)) return 'quantityError';
  if (/INVALID_CONTACT_PHONE/.test(message)) return 'phoneError';
  if (/CUSTOMER_LIMIT_EXCEEDED/.test(message)) return 'limitError';
  if (/CAPACITY|SOLD_OUT|UNAVAILABLE|PORTIONS|TOO_LATE|OVERLAP|CONFLICT|INVALID_BOOKING_TRANSITION|BOOKING_NOT_FOUND|EXPIRED|CLOSED/.test(message)) return 'stale';
  return 'submitError';
}

interface Props {
  provider: KitchenProvider;
  batch?: MealBatch;
  requestKey: (signature: string) => string;
  onSent: (signature: string) => void;
  onClose: () => void;
  refresh: () => void;
}

export function RequestForm({ provider, batch, requestKey, onSent, onClose, refresh }: Props) {
  const { locale, label } = useKitchenCopy();
  const s = useKitchenStyles();
  const dir = useDirection();
  const [quantity, setQuantity] = useState('1');
  const [guests, setGuests] = useState('');
  const [hours, setHours] = useState('1');
  const [date, setDate] = useState('');
  const duration = batch ? null : wholeNumber(hours, 24);
  const [time, setTime] = useState('');
  const sessionPhone = useSession(state => state.isSignedIn ? state.phone : null);
  const [editedPhone, setEditedPhone] = useState<string | null>(null);
  const phone = editedPhone ?? kitchenContactPhone(sessionPhone ?? '') ?? '';
  const [location, setLocation] = useState('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState<KitchenLabel | null>(null);
  const times = useChefTimes(provider.id, date, duration, time);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const portions = batch ? wholeNumber(quantity, availableToCustomer(batch) ?? 0) : null;

  async function send() {
    if (inFlight.current) return;
    setError(null);
    if (!location.trim()) return setError('fields');
    const contactPhone = kitchenContactPhone(phone);
    if (!contactPhone) return setError('phoneError');
    const common = { contact_phone: contactPhone, location: location.trim(), details: details.trim() };
    let request: Omit<MealRequest, 'request_id'> | Omit<ChefRequest, 'request_id'>;
    if (batch) {
      if (Date.parse(batch.cutoff_at) <= Date.now()) return setError('expired');
      if (!portions) return setError(wholeNumber(quantity, batch.portions_left) ? 'limitError' : 'quantityError');
      request = { batch_id: batch.id, quantity: portions, ...common };
    } else {
      const serviceAt = cairoLocalToIso(date, time);
      if (!serviceAt || Date.parse(serviceAt) <= Date.now()) return setError('dates');
      if (times.selected !== serviceAt) return setError(times.taken ? 'timeTaken' : 'dates');
      const party = wholeNumber(guests, 200);
      if (!duration || !party) return setError('chefNumbers');
      request = { provider_id: provider.id, service_at: serviceAt, hours: duration, guests: party, ...common };
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const signature = JSON.stringify(request);
      const requestId = requestKey(signature);
      if ('batch_id' in request) await kitchens.requestMeal({ ...request, request_id: requestId });
      else await kitchens.requestChef({ ...request, request_id: requestId });
      onSent(signature);
    } catch (e) {
      const reason = customerKitchenError(e);
      setError(reason);
      if (reason === 'timeTaken') {
        setTime('');
        times.refresh();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <View style={s.stack}>
    {batch ? <Field label={label('quantity')} value={quantity} onChangeText={setQuantity}
      keyboardType="number-pad" maxLength={3} editable={!busy} /> : <>
      <KitchenDateField label={label('date')} value={date} editable={!busy}
        onChangeText={next => { setDate(next); setTime(''); setError(null); }} />
      <Field label={label('hours')} value={hours} keyboardType="number-pad" maxLength={2} editable={!busy}
        onChangeText={next => { setHours(next); setTime(''); setError(null); }} />
      <ChefTimePicker key={date} times={times} value={time} busy={busy}
        onChange={next => { setTime(next); setError(null); }} />
      <Field label={label('guests')} value={guests} onChangeText={setGuests}
        keyboardType="number-pad" maxLength={3} editable={!busy} />
    </>}
    <Field label={label(batch ? 'location' : 'chefLocation')} value={location} onChangeText={setLocation}
      maxLength={500} editable={!busy} />
    <Field label={label('contactPhone')} value={phone} onChangeText={setEditedPhone}
      keyboardType="phone-pad" textContentType="telephoneNumber" autoComplete="tel"
      style={{ writingDirection: 'ltr' }} maxLength={40} editable={!busy} />
    <KitchenText kind="muted">{label('contactHint')}</KitchenText>
    <Field label={label(batch ? 'mealNotes' : 'chefNotes')} value={details} onChangeText={setDetails}
      maxLength={2000} multiline editable={!busy} />
    {!!batch && portions !== null && <KitchenText>{label('total')} · {kitchenPrice(portions * batch.price_egp, locale)}</KitchenText>}
    <KitchenText kind="muted">{label(batch ? 'mealTerms' : 'chefTerms')}</KitchenText>
    {error && <KitchenText kind="error">{label(error)}</KitchenText>}
    {error === 'limitError' && <Action icon="refresh" label={label('refresh')} onPress={refresh} secondary />}
    {(error === 'expired' || error === 'stale') && <Action icon="refresh" label={label('refresh')} onPress={refresh} secondary />}
    <Action icon="send" label={label(batch ? 'sendMeal' : 'sendChef')} disabled={busy || (!batch && !times.selected)} onPress={() => void send()} />
    <Action icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} label={label('back')} disabled={busy} onPress={onClose} secondary />
  </View>;
}
