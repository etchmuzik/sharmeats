import { useDirection } from '../lib/direction';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { formatKitchenTime, kitchens, type KitchenBooking } from '../data/kitchens';
import { formatNumber } from '../lib/format';
import { kitchenPrice } from './price';
import { useKitchenCopy, type KitchenLabel } from './copy';
import { Action, KitchenText, useKitchenStyles } from './Controls';
import { customerKitchenError } from './RequestForm';

export function BookingCard({ booking, onChanged, refresh }: {
  booking: KitchenBooking; onChanged: () => void; refresh: () => void;
}) {
  const { locale, label } = useKitchenCopy();
  const s = useKitchenStyles();
  const dir = useDirection();
  const [decision, setDecision] = useState<'cancel' | 'accept_quote' | null>(null);
  const [error, setError] = useState<KitchenLabel | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const upcoming = Date.parse(booking.service_at) > Date.now();
  const awaiting = booking.status === 'requested' || booking.status === 'quoted';
  const status = awaiting && !upcoming ? 'cancelled' : booking.status;
  const canCancel = upcoming && (awaiting || booking.status === 'confirmed');
  const canAccept = upcoming && booking.kind === 'chef' && status === 'quoted' &&
    booking.total_egp !== null && !!booking.quote_details;
  const confirmDecision = async () => {
    if (lock.current || !decision || (decision === 'accept_quote' ? !canAccept : !canCancel)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await kitchens.act(booking.id, decision);
      onChanged();
    } catch (e) {
      setError(customerKitchenError(e));
      setDecision(null);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <View style={s.card}>
    <KitchenText kind="muted">{label(booking.kind === 'meal' ? 'meals' : 'chef')} · {label(status)}</KitchenText>
    <KitchenText kind="heading">{booking.title}</KitchenText>
    {booking.provider_name !== booking.title && <KitchenText>{booking.provider_name}</KitchenText>}
    <KitchenText>{label('serviceAt')} · {formatKitchenTime(booking.service_at, locale)}</KitchenText>
    <KitchenText>{booking.location}</KitchenText>
    {booking.quantity !== null && <KitchenText>{label('quantity')} · {formatNumber(booking.quantity, locale)}</KitchenText>}
    {booking.guests !== null && <KitchenText>{label('guests')} · {formatNumber(booking.guests, locale)}</KitchenText>}
    {booking.hours !== null && <KitchenText>{label('hours')} · {formatNumber(booking.hours, locale)}</KitchenText>}
    {!!booking.details && <KitchenText>{label('yours')} · {booking.details}</KitchenText>}
    {!!booking.quote_details && <KitchenText>{label('quote')} · {booking.quote_details}</KitchenText>}
    {booking.total_egp !== null && <KitchenText>{label('total')} · {kitchenPrice(booking.total_egp, locale)}</KitchenText>}
    {(status !== 'cancelled' && status !== 'declined') &&
      <KitchenText kind="muted">{label(booking.kind === 'meal' ? 'mealPayment' : 'chefPayment')}</KitchenText>}
    {error && <>
      <KitchenText kind="error">{label(error)}</KitchenText>
      <Action secondary icon="refresh" label={label('refresh')} onPress={refresh} />
    </>}
    {decision && (decision === 'accept_quote' ? canAccept : canCancel) ? <>
      <KitchenText>{label(decision === 'accept_quote' ? 'acceptTerms' : 'cancelTerms')}</KitchenText>
      <Action icon={decision === 'accept_quote' ? 'check' : 'close'} label={label(decision === 'accept_quote' ? 'accept' : 'cancel')}
        onPress={() => void confirmDecision()} disabled={busy} />
      <Action icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} label={label('back')} onPress={() => setDecision(null)} disabled={busy} secondary />
    </> : <>
      {canAccept && <Action icon="check" label={label('accept')} onPress={() => setDecision('accept_quote')} />}
      {canCancel && <Action icon="close" label={label('cancel')} onPress={() => setDecision('cancel')} secondary />}
    </>}
  </View>;
}
