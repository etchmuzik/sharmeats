import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { PrimaryButton } from '../components/PrimaryButton';
import { formatKitchenTime, kitchens, type ProviderBooking } from '../data/kitchens';
import { KitchenText, Field, useKitchenStyles } from './Controls';
import { useProviderLanguage } from './providerControls';
import { numericInput, providerActions } from './providerActions';
import type { ProviderAction } from './ProviderApplicationForm';

export function ProviderRequest({ booking, busy, perform, now }: {
  booking: ProviderBooking; busy: boolean; perform: ProviderAction; now: number;
}) {
  const { word, locale } = useProviderLanguage();
  const styles = useKitchenStyles();
  const [amount, setAmount] = useState('');
  const [terms, setTerms] = useState('');
  const price = numericInput(amount);
  const isMeal = booking.kind === 'meal';
  const actions = providerActions(booking, now);
  const negativeAction = (cancel: boolean) => {
    const label = word(cancel ? 'cancel' : 'decline');
    Alert.alert(label, booking.title, [
      { text: word('keep'), style: 'cancel' },
      { text: label, style: 'destructive', onPress: () => { void perform(() => kitchens.act(booking.id, cancel ? 'cancel' : 'decline')); } },
    ]);
  };

  return <View style={styles.card}>
    <KitchenText kind="heading">{booking.title || word(isMeal ? 'home' : 'chef')}</KitchenText>
    <KitchenText>{word(actions.status)} · {formatKitchenTime(booking.service_at, locale)} · {word('cairo')}</KitchenText>
    {booking.contact_phone && (actions.status === 'requested' || actions.status === 'quoted' || actions.status === 'confirmed') &&
      <KitchenText>{word('contactPhone')} · <Text selectable>{'\u2066' + booking.contact_phone + '\u2069'}</Text></KitchenText>}
    <KitchenText>{word('location')} · {booking.location}</KitchenText>
    <KitchenText>{isMeal ? `${word('quantity')} · ${booking.quantity}` : `${word('guests')} · ${booking.guests} · ${word('hours')} · ${booking.hours}`}</KitchenText>
    {booking.details ? <KitchenText>{booking.details}</KitchenText> : null}
    {booking.total_egp != null && <KitchenText>{word('cost')} · {booking.total_egp.toLocaleString(locale)}</KitchenText>}
    {booking.quote_details ? <KitchenText>{booking.quote_details}</KitchenText> : null}
    {actions.confirmMeal && <PrimaryButton icon="check" label={word('accept')} disabled={busy}
      onPress={() => perform(() => kitchens.act(booking.id, 'confirm_meal'))} />}
    {actions.sendQuote && <View style={styles.stack}>
      <KitchenText>{word('quoteTerms')}</KitchenText>
      <Field label={word('total')} value={amount} onChangeText={setAmount} editable={!busy} keyboardType="decimal-pad" />
      <Field maxLength={2000} label={word('terms')} value={terms} onChangeText={setTerms} editable={!busy} multiline />
      <PrimaryButton icon="send" label={word('quote')} disabled={busy || !Number.isFinite(price) || price <= 0 || price > 1000000 || !terms.trim()}
        onPress={() => perform(() => kitchens.act(booking.id, 'quote', price, terms.trim()))} />
    </View>}
    {actions.decline && <PrimaryButton variant="secondary" icon="close" label={word('decline')} disabled={busy} onPress={() => negativeAction(false)} />}
    {actions.cancel && <PrimaryButton variant="secondary" icon="close" label={word('cancel')} disabled={busy} onPress={() => negativeAction(true)} />}
    {actions.complete && <PrimaryButton icon="check" label={word('complete')} disabled={busy}
      onPress={() => perform(() => kitchens.act(booking.id, 'complete'))} />}
  </View>;
}
