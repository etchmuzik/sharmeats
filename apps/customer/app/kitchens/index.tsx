import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, ScrollView, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { kitchens, type KitchenBooking, type KitchenProvider, type MealBatch } from '../../src/data/kitchens';
import type { KitchenResult } from '../../src/data/kitchens/submit';
import { submissionFeedback, watchBookings } from '../../src/kitchens/bookingUpdates';
import { useSession } from '../../src/store/session';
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
  | { kind: 'bookings'; entries: KitchenBooking[]; checkedAt: number; failed?: boolean };

export default function KitchensScreen() {
  const owner = useSession(s => s.phone);
  return <KitchensContent key={owner ?? 'anonymous'} />;
}

function KitchensContent() {
  const params = useLocalSearchParams<{ service?: string; view?: string }>();
  const service = params.service === 'chef' ? 'chef' : 'meals';
  const tab: Tab = params.view === 'bookings' ? 'bookings' : service;
  const activeTab = useRef(tab);
  useLayoutEffect(() => { activeTab.current = tab; }, [tab]);
  const router = useRouter();
  const { label, locale } = useKitchenCopy();
  const dir = useDirection();
  const s = useKitchenStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<Result>({ kind: 'loading' });
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState<KitchenResult | 'sentElsewhere' | 'changed' | null>(null);
  const refresh = () => setGeneration(prev => prev + 1);
  const changeTab = (next: Tab) => {
    activeTab.current = next;
    setNotice(null);
    router.setParams({ service: next === 'bookings' ? service : next, view: next === 'bookings' ? 'bookings' : 'catalog' });
  };
  const submitted = (result: KitchenResult, current: boolean) => {
    const feedback = submissionFeedback(result, current && activeTab.current === service, activeTab.current === 'bookings');
    setNotice(feedback.notice);
    if (feedback.action === 'open') router.setParams({ service, view: 'bookings' });
    if (feedback.action === 'refresh') refresh();
  };
  const listBookings = tab === 'bookings';
  useFocusEffect(useCallback(() => {
    setData({ kind: 'loading' });
    if (listBookings) {
      const updates = watchBookings(
        () => kitchens.myBookings(),
        (entries, checkedAt) => setData({ kind: 'bookings', entries, checkedAt }),
        () => setData(old => old.kind === 'bookings' ? { ...old, failed: true } : { kind: 'error' }),
      );
      const subscription = AppState.addEventListener('change', state => updates.setActive(state === 'active'));
      updates.setActive(AppState.currentState == null || AppState.currentState === 'active');
      return () => { updates.stop(); subscription.remove(); };
    }
    let active = true;
    kitchens.catalog().then(catalog => { if (active) setData({ kind: 'catalog', ...catalog }); })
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
    const time = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    content = <>
      <KitchenText kind="muted">{label('lastChecked')} · {time.format(data.checkedAt)}</KitchenText>
      {data.failed && <KitchenText kind="error">{label('refreshFailed')}</KitchenText>}
      {data.entries.length ? data.entries.map(booking =>
        <BookingCard key={booking.id} booking={booking} refresh={refresh} onChanged={changed} />)
        : <KitchenText>{label('emptyBookings')}</KitchenText>}
    </>;
  } else if (data.kind === 'catalog') {
    content = <Catalog key={service} service={service} providers={data.providers} batches={data.batches}
      onSent={submitted} refresh={refresh} />;
  }

  return <View style={s.page}>
    <ThemedStatusBar />
    <ScrollView keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 32 }]}>
      <View style={[s.header, dir.row]}>
        <BackButton fallback={'/(tabs)/home' as Href} />
        <View style={s.headerText}><KitchenText kind="title">{label('title')}</KitchenText></View>
      </View>
      <View accessibilityRole="tablist" accessibilityLabel={label('title')} style={[s.tabs, dir.row]}>
        {(['meals', 'chef', 'bookings'] as const).map(key =>
          <Action key={key} icon={key === 'meals' ? 'mealReady' : key === 'chef' ? 'chef' : 'calendar'} label={label(key)} onPress={() => changeTab(key)} selected={tab === key} secondary />)}
      </View>
      {notice && <KitchenText kind="notice">{label(notice)}</KitchenText>}
      {content}
      {!loading && <Action secondary icon="refresh" label={label('refresh')} onPress={refresh} />}
      <Action secondary icon="openStore" label={label('provider')} onPress={() => router.push('/kitchens/provider' as Href)} />
    </ScrollView>
  </View>;
}
