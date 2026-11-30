import { useCallback, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { kitchens, newKitchenRequestId, type KitchenBooking, type KitchenProvider, type MealBatch } from '../../src/data/kitchens';
import { Action, KitchenText, useKitchenStyles } from '../../src/kitchens/Controls';
import { BookingCard } from '../../src/kitchens/BookingCard';
import { Catalog } from '../../src/kitchens/Catalog';
import { useKitchenCopy } from '../../src/kitchens/copy';
import { useDirection } from '../../src/lib/direction';
import { ThemedStatusBar, useThemeColors } from '../../src/themeProvider';

type Tab = 'meals' | 'chef' | 'bookings';
type Result =
  | { kind: 'loading' | 'error' }
  | { kind: 'catalog'; providers: KitchenProvider[]; batches: MealBatch[] }
  | { kind: 'bookings'; entries: KitchenBooking[] };

export default function KitchensScreen() {
  const params = useLocalSearchParams<{ service?: string; view?: string }>();
  const service = params.service === 'chef' ? 'chef' : 'meals';
  const tab: Tab = params.view === 'bookings' ? 'bookings' : service;
  const router = useRouter();
  const { label } = useKitchenCopy();
  const dir = useDirection();
  const s = useKitchenStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<Result>({ kind: 'loading' });
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState<'submitted' | 'changed' | null>(null);
  const retryKeys = useRef(new Map<string, string>());
  const requestKey = (signature: string) => {
    const prior = retryKeys.current.get(signature);
    if (prior) return prior;
    const id = newKitchenRequestId();
    retryKeys.current.set(signature, id);
    return id;
  };
  const refresh = () => setGeneration(prev => prev + 1);
  const changeTab = (next: Tab) => {
    setNotice(null);
    router.setParams({ service: next === 'bookings' ? service : next, view: next === 'bookings' ? 'bookings' : 'catalog' });
  };
  const submitted = (signature: string) => {
    retryKeys.current.delete(signature);
    setNotice('submitted');
    router.setParams({ service, view: 'bookings' });
    refresh();
  };
  const listBookings = tab === 'bookings';
  useFocusEffect(useCallback(() => {
    let active = true;
    setData({ kind: 'loading' });
    const read: Promise<Result> = listBookings
      ? kitchens.myBookings().then(entries => ({ kind: 'bookings', entries }))
      : kitchens.catalog().then(catalog => ({ kind: 'catalog', ...catalog }));
    read.then(result => { if (active) setData(result); })
      .catch(() => { if (active) setData({ kind: 'error' }); });
    return () => { active = false; };
  }, [listBookings, generation]));
  const loading = data.kind === 'loading' || (listBookings && data.kind === 'catalog') ||
    (!listBookings && data.kind === 'bookings');

  let content: ReactNode;
  if (loading) {
    content = <ActivityIndicator color={colors.accent} />;
  } else if (data.kind === 'error') {
    content = <KitchenText kind="error">{label('loadError')}</KitchenText>;
  } else if (data.kind === 'bookings') {
    const changed = () => { setNotice('changed'); refresh(); };
    content = data.entries.length ? data.entries.map(booking =>
      <BookingCard key={booking.id} booking={booking} refresh={refresh} onChanged={changed} />)
      : <KitchenText>{label('emptyBookings')}</KitchenText>;
  } else if (data.kind === 'catalog') {
    content = <Catalog key={service} service={service} providers={data.providers} batches={data.batches}
      requestKey={requestKey} onSent={submitted} refresh={refresh} />;
  }

  return <View style={s.page}>
    <ThemedStatusBar />
    <ScrollView keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 32 }]}>
      <View style={[s.header, dir.row]}>
        <BackButton fallback={'/(tabs)/home' as Href} />
        <View style={s.headerText}><KitchenText kind="title">{label('title')}</KitchenText></View>
      </View>
      <View style={[s.tabs, dir.row]}>
        {(['meals', 'chef', 'bookings'] as const).map(key =>
          <Action key={key} icon={key === 'meals' ? 'mealReady' : key === 'chef' ? 'chef' : 'calendar'} label={label(key)} onPress={() => changeTab(key)} selected={tab === key} secondary />)}
      </View>
      {notice && <KitchenText>{label(notice)}</KitchenText>}
      {content}
      {!loading && <Action secondary icon="refresh" label={label('refresh')} onPress={refresh} />}
      <Action secondary icon="openStore" label={label('provider')} onPress={() => router.push('/kitchens/provider' as Href)} />
    </ScrollView>
  </View>;
}
