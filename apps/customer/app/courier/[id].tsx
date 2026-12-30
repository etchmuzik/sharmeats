import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Platform, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import MapView, { Marker } from '../../src/components/DeliveryMap';
import { useCourierCopy, type CourierLabel } from '../../src/courier/copy';
import { courierCanCancel, courierError, courierIsOpen, courierStage } from '../../src/courier/journey';
import { courier, type CourierJob } from '../../src/data/courier';
import { Action, KitchenText, useKitchenStyles } from '../../src/kitchens/Controls';
import { kitchenPrice } from '../../src/kitchens/price';
import { dialerUrl } from '../../src/lib/dial';
import { useDirection } from '../../src/lib/direction';
import { font, radius } from '../../src/theme';
import { ThemedStatusBar, useThemeColors } from '../../src/themeProvider';

const POLL_MS = 10_000;

export default function CourierJobScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { locale, label } = useCourierCopy();
  const router = useRouter();
  const dir = useDirection();
  const s = useKitchenStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [job, setJob] = useState<CourierJob | null>(null);
  const [error, setError] = useState<CourierLabel | null>(null);
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  const open = !job || courierIsOpen(job.status);

  useFocusEffect(useCallback(() => {
    let active = true;
    let sequence = 0;
    const load = async () => {
      if (AppState.currentState === 'background') return;
      const request = ++sequence;
      try {
        const next = await courier.job(id);
        if (!active || request !== sequence) return;
        if (next) { setJob(next); setError(previous => previous === 'errChanged' ? previous : null); }
        else setError('errGeneral');
      } catch {
        // Keep the last known state, and the codes on it, through a bad signal.
        if (active && request === sequence) setError('errGeneral');
      }
    };
    void load();
    const timer = open ? setInterval(() => void load(), POLL_MS) : undefined;
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    return () => { active = false; clearInterval(timer); foreground.remove(); };
  }, [id, open, generation]));

  async function cancel() {
    if (!job || busy) return;
    setBusy(true);
    try { await courier.cancel(job); setError(null); } catch (e) { setError(courierError(e)); }
    setBusy(false);
    setGeneration(n => n + 1);
  }
  const askCancel = () => {
    // react-native-web has no Alert buttons.
    if (Platform.OS === 'web') { if (window.confirm(label('cancelAsk'))) void cancel(); return; }
    Alert.alert(label('cancel'), label('cancelAsk'), [
      { text: label('keep'), style: 'cancel' },
      { text: label('cancel'), style: 'destructive', onPress: () => void cancel() },
    ]);
  };

  const detail = job?.detail;
  const price = job ? kitchenPrice(job.fee_egp, locale) : '';
  const code = (title: CourierLabel, help: CourierLabel, value: string, share?: boolean) => <View key={title} style={s.card}>
    <KitchenText kind="muted">{label(title)}</KitchenText>
    <Text selectable accessibilityLabel={`${label(title)}: ${value.split('').join(' ')}`}
      style={{ fontSize: font.sizes['6xl'], fontWeight: font.weights.extrabold, letterSpacing: 8, color: colors.ink, textAlign: 'center' }}>{value}</Text>
    <KitchenText>{label(help, { price, name: detail?.dropoff.name ?? '' })}</KitchenText>
    {share && <Action icon="share" label={label('shareCode')} secondary
      onPress={() => { void Share.share({ message: label('shareText', { code: value }) }).catch(() => {}); }} />}
  </View>;
  const rider = detail?.rider;
  const dial = dialerUrl(rider?.phone);

  return <View style={s.page}>
    <ThemedStatusBar />
    <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 32 }]}>
      <View style={[s.header, dir.row]}>
        <BackButton fallback={'/courier' as Href} />
        <View style={s.headerText}>
          <KitchenText kind="title">{job ? label(courierStage(job.status), { name: job.to_name ?? '' }) : label('title')}</KitchenText>
        </View>
      </View>
      {error && <KitchenText kind="error">{label(error)}</KitchenText>}
      {!job && !error && <ActivityIndicator color={colors.accent} />}
      {job && detail && <>
        {detail.return_code && code('returnCode', 'returnCodeHelp', detail.return_code)}
        {detail.pickup_code && code('pickupCode', 'pickupCodeHelp', detail.pickup_code)}
        {rider && <View style={s.card}>
          <KitchenText kind="muted">{label('rider')}</KitchenText>
          <KitchenText>{[rider.name, rider.plate].filter(Boolean).join(' · ')}</KitchenText>
          {rider.lat != null && rider.lng != null && <View style={{ height: 190, borderRadius: radius.lg, overflow: 'hidden' }}>
            <MapView style={StyleSheet.absoluteFill}
              region={{ latitude: rider.lat, longitude: rider.lng, latitudeDelta: 0.03, longitudeDelta: 0.03 }}>
              <Marker coordinate={{ latitude: rider.lat, longitude: rider.lng }} title={label('rider')} />
            </MapView>
          </View>}
          {dial && <Action icon="phone" label={label('call')} onPress={() => { void Linking.openURL(dial).catch(() => {}); }} />}
        </View>}
        {detail.delivery_code && code('deliveryCode', 'deliveryCodeHelp', detail.delivery_code, true)}
        <View style={s.card}>
          {(['pickup', 'dropoff'] as const).map(end => <View key={end}>
            <KitchenText kind="muted">{label(end === 'pickup' ? 'from' : 'to')}</KitchenText>
            <KitchenText>{[detail[end].name, detail[end].address].filter(Boolean).join(' · ')}</KitchenText>
          </View>)}
          <KitchenText kind="muted">{label('price')}</KitchenText>
          <KitchenText>{price}{job.cash_paid ? ` · ${label('paid')}` : ''}</KitchenText>
          <KitchenText kind="muted">{job.reference}</KitchenText>
        </View>
        {courierCanCancel(job.status) && <Action icon="cancel" label={label('cancel')} secondary disabled={busy} onPress={askCancel} />}
        <Action icon="help" label={label('support')} secondary onPress={() => router.push('/support')} />
      </>}
      {error && <Action icon="refresh" label={label('refresh')} secondary onPress={() => { setError(null); setGeneration(n => n + 1); }} />}
    </ScrollView>
  </View>;
}
