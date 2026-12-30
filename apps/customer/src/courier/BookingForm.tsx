import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { MapPinPicker } from '../components/MapPinPicker';
import { courier, newCourierRequestId, type CourierContact, type CourierOptions, type CourierQuote } from '../data/courier';
import { useDeliveryLocation } from '../hooks/useDeliveryLocation';
import { Action, Field, KitchenText, useKitchenStyles } from '../kitchens/Controls';
import { kitchenContactPhone } from '../kitchens/bookingInputs';
import { kitchenPrice } from '../kitchens/price';
import { useDirection } from '../lib/direction';
import { formatNumber } from '../lib/format';
import { useSession } from '../store/session';
import { useThemeColors } from '../themeProvider';
import { isCourierLabel, useCourierCopy, type CourierLabel } from './copy';
import { courierError, wholePounds } from './journey';

const steps = ['pickup', 'dropoff', 'parcel', 'review'] as const;
type Step = (typeof steps)[number];
const headings = { pickup: 'stepPickup', dropoff: 'stepDropoff', parcel: 'stepParcel', review: 'stepReview' } as const;
const emptyContact = { name: '', phone: '', address: '', notes: '' };

export function BookingForm({ options, onBooked, onMapTouch }: {
  options: CourierOptions;
  onBooked: (id: string) => void;
  onMapTouch: (active: boolean) => void;
}) {
  const { locale, label } = useCourierCopy();
  const s = useKitchenStyles();
  const dir = useDirection();
  const colors = useThemeColors();
  const sessionPhone = useSession(state => state.phone);
  const [step, setStep] = useState<Step>('pickup');
  const pins = { pickup: useDeliveryLocation('manual'), dropoff: useDeliveryLocation('manual') };
  const [contacts, setContacts] = useState({
    pickup: { ...emptyContact, phone: sessionPhone ?? '' }, dropoff: emptyContact,
  });
  const [category, setCategory] = useState<string | null>(null);
  const [band, setBand] = useState(options.bands?.length === 1 ? options.bands[0].code : null);
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const [fragile, setFragile] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [quote, setQuote] = useState<CourierQuote | null>(null);
  const [error, setError] = useState<CourierLabel | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // One id for the whole form: a booking whose answer was lost is found again
  // instead of being made twice.
  const [requestId] = useState(newCourierRequestId);

  const name = (key: string) => isCourierLabel(key) ? label(key) : key;
  const terms = options.terms?.[locale] ?? options.terms?.en ?? [];
  const chosenBand = options.bands?.find(b => b.code === band);
  const pounds = wholePounds(value);
  const back = () => { setError(null); setStep(steps[steps.indexOf(step) - 1]); };

  async function once(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) {
      const reason = courierError(e);
      setError(reason);
      // The old price can't be booked any more.
      if (reason === 'errPrice') await readPrice().catch(() => setQuote(null));
    } finally { inFlight.current = false; setBusy(false); }
  }

  async function readPrice() {
    const from = pins.pickup.pin?.point, to = pins.dropoff.pin?.point;
    if (!from || !to || !category || !band || pounds === null) return;
    setQuote(null);
    setQuote(await courier.quote({ pickup: from, dropoff: to, category, band, valueEgp: pounds, fragile }));
  }

  useEffect(() => {
    if (step === 'review') void once(readPrice);
    // A price belongs to what was entered before this step was opened.
  }, [step]);

  function next() {
    setError(null);
    if (step === 'pickup' || step === 'dropoff') {
      const contact = contacts[step];
      if (!pins[step].pin || pins[step].locating) return setError('needPin');
      if (!contact.address.trim() || !contact.name.trim() || !contact.phone.trim()) return setError('needFields');
      const phone = kitchenContactPhone(contact.phone);
      if (!phone) return setError('errPhone');
      setContacts({ ...contacts, [step]: { ...contact, phone } });
    } else if (step === 'parcel') {
      if (!category || !chosenBand || pounds === null) return setError('needParcel');
      if (pounds > chosenBand.max_value_egp) return setError('errValue');
    }
    setStep(steps[steps.indexOf(step) + 1]);
  }

  const contactOf = (end: 'pickup' | 'dropoff'): CourierContact => contacts[end];
  let body;
  if (step === 'pickup' || step === 'dropoff') {
    const contact = contacts[step];
    const edit = (patch: Partial<typeof emptyContact>) => setContacts({ ...contacts, [step]: { ...contact, ...patch } });
    const mine = step === 'pickup';
    body = <>
      <MapPinPicker key={step} location={pins[step]} onInteractionChange={onMapTouch} pinRequired disabled={busy} />
      <Field label={label('address')} value={contact.address} onChangeText={address => edit({ address })} maxLength={300} />
      <Field label={label(mine ? 'yourName' : 'theirName')} value={contact.name} onChangeText={text => edit({ name: text })}
        maxLength={80} autoComplete={mine ? 'name' : 'off'} />
      <Field label={label(mine ? 'yourPhone' : 'theirPhone')} value={contact.phone} onChangeText={phone => edit({ phone })}
        keyboardType="phone-pad" autoComplete={mine ? 'tel' : 'off'} style={{ writingDirection: 'ltr' }} maxLength={40} />
      <Field label={label('notes')} value={contact.notes} onChangeText={notes => edit({ notes })} maxLength={300} multiline />
    </>;
  } else if (step === 'parcel') {
    body = <>
      <KitchenText kind="muted">{label('refused', { list: (options.refused ?? []).map(name).join(locale === 'ar' ? '، ' : ', ') })}</KitchenText>
      <KitchenText>{label('kind')}</KitchenText>
      <View style={[s.tabs, dir.row]}>
        {(options.categories ?? []).map(key => <Action key={key} icon={category === key ? 'radioOn' : 'radioOff'} label={name(key)}
          selected={category === key} secondary onPress={() => setCategory(key)} />)}
      </View>
      <KitchenText>{label('size')}</KitchenText>
      <View style={[s.tabs, dir.row]}>
        {(options.bands ?? []).map(b => <Action key={b.code} icon={band === b.code ? 'radioOn' : 'radioOff'}
          label={label('upTo', { kg: formatNumber(Number(b.max_weight_kg), locale) })}
          selected={band === b.code} secondary onPress={() => setBand(b.code)} />)}
      </View>
      <Field label={label('value', { max: formatNumber(chosenBand?.max_value_egp ?? Math.max(0, ...(options.bands ?? []).map(b => b.max_value_egp)), locale) })}
        value={value} onChangeText={setValue} keyboardType="number-pad" maxLength={9} />
      <Field label={label('description')} value={description} onChangeText={setDescription} maxLength={200} />
      <Action icon={fragile ? 'check' : 'add'} label={label('fragile')} selected={fragile} secondary onPress={() => setFragile(!fragile)} />
    </>;
  } else {
    const price = quote && kitchenPrice(quote.price_egp, locale);
    body = <>
      {(['pickup', 'dropoff'] as const).map(end => <View key={end}>
        <KitchenText kind="muted">{label(end === 'pickup' ? 'from' : 'to')}</KitchenText>
        <KitchenText>{contacts[end].name}{' · '}{contacts[end].address}</KitchenText>
      </View>)}
      <KitchenText kind="muted">{[category && name(category), chosenBand && label('upTo', { kg: formatNumber(Number(chosenBand.max_weight_kg), locale) }),
        fragile && label('fragile')].filter(Boolean).join(' · ')}</KitchenText>
      {price ? <>
        <KitchenText kind="muted">{label('price')}</KitchenText>
        <KitchenText kind="heading">{price}</KitchenText>
        <KitchenText>{label('payCash')}</KitchenText>
        {chosenBand && <KitchenText>{label('payBack', { max: formatNumber(chosenBand.max_value_egp, locale) })}</KitchenText>}
        {terms.length > 0 && <Action icon="doc" label={label('showTerms')} selected={termsOpen} secondary onPress={() => setTermsOpen(!termsOpen)} />}
        {termsOpen && <View testID="courier-terms" style={s.card}>
          {terms.map((line, i) => <KitchenText key={i}>{`${formatNumber(i + 1, locale)}. ${line}`}</KitchenText>)}
        </View>}
        <Action icon={accepted ? 'check' : 'checkbox'} label={label('terms')} selected={accepted} secondary
          disabled={busy} onPress={() => setAccepted(!accepted)} />
        <Action icon="scooter" label={label('book', { price })} disabled={busy || !accepted}
          onPress={() => void once(async () => onBooked(await courier.book(quote.quote_id, contactOf('pickup'), contactOf('dropoff'), description, requestId)))} />
      </> : busy ? <ActivityIndicator color={colors.accent} />
        : <Action icon="refresh" label={label('newPrice')} onPress={() => void once(readPrice)} />}
    </>;
  }

  return <View style={s.stack}>
    <KitchenText kind="heading">{label(headings[step])}</KitchenText>
    {step === 'pickup' && options.rider_free === false && <KitchenText kind="muted">{label('noRider')}</KitchenText>}
    {body}
    {error && <KitchenText kind="error">{label(error)}</KitchenText>}
    {step !== 'review' && <Action icon={dir.isRtl ? 'chevronBack' : 'chevronForward'} label={label('next')} onPress={next} />}
    {step !== 'pickup' && <Action icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} label={label('back')} secondary disabled={busy} onPress={back} />}
  </View>;
}
