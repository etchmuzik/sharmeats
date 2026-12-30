import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { Redirect, useFocusEffect, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { BookingForm } from '../../src/courier/BookingForm';
import { useCourierCopy } from '../../src/courier/copy';
import { courierStage } from '../../src/courier/journey';
import { courier, type CourierJob, type CourierOptions } from '../../src/data/courier';
import { Action, KitchenText, useKitchenStyles } from '../../src/kitchens/Controls';
import { kitchenPrice } from '../../src/kitchens/price';
import { useDirection } from '../../src/lib/direction';
import { useSession } from '../../src/store/session';
import { ThemedStatusBar, useThemeColors } from '../../src/themeProvider';

export default function CourierScreen() {
  const { locale, label } = useCourierCopy();
  const router = useRouter();
  const dir = useDirection();
  const s = useKitchenStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const signedIn = useSession(state => state.isSignedIn);
  const [tab, setTab] = useState<'new' | 'mine'>('new');
  const [options, setOptions] = useState<CourierOptions | null>(null);
  const [jobs, setJobs] = useState<CourierJob[] | 'error' | null>(null);
  const [mapActive, setMapActive] = useState(false);
  const [generation, setGeneration] = useState(0);

  useFocusEffect(useCallback(() => {
    let active = true;
    void courier.options().then(result => { if (active) setOptions(result); });
    // Past parcels stay readable while new ones are closed.
    if (signedIn) courier.jobs().then(rows => { if (active) setJobs(rows); }).catch(() => { if (active) setJobs('error'); });
    else setJobs([]);
    return () => { active = false; };
  }, [signedIn, generation]));

  // Off means there is no such screen, unless this customer still has parcels.
  if (options && !options.available && !options.sign_in && Array.isArray(jobs) && jobs.length === 0) {
    return <Redirect href={'/(tabs)/home' as Href} />;
  }
  return <View style={s.page}>
    <ThemedStatusBar />
    <ScrollView keyboardShouldPersistTaps="handled" scrollEnabled={!mapActive}
      contentContainerStyle={[s.content, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 32 }]}>
      <View style={[s.header, dir.row]}>
        <BackButton fallback={'/(tabs)/home' as Href} />
        <View style={s.headerText}><KitchenText kind="title">{label('title')}</KitchenText></View>
      </View>
      <View style={[s.tabs, dir.row]}>
        <Action icon="add" label={label('newParcel')} selected={tab === 'new'} secondary onPress={() => setTab('new')} />
        <Action icon="history" label={label('myParcels')} selected={tab === 'mine'} secondary onPress={() => setTab('mine')} />
      </View>
      {/* Kept mounted so looking at the list never clears a half-filled form. */}
      <View style={tab === 'new' ? undefined : { display: 'none' }}>
        {!options ? <ActivityIndicator color={colors.accent} />
          : options.available ? <BookingForm key={generation} options={options} onMapTouch={setMapActive} onBooked={id => {
            setGeneration(n => n + 1);
            setTab('mine');
            router.push({ pathname: '/courier/[id]', params: { id } });
          }} />
          : options.sign_in ? <View style={s.stack}>
            <KitchenText>{label('signInNeeded')}</KitchenText>
            <Action icon="signIn" label={label('signIn')} onPress={() => router.push('/signin')} />
          </View>
          : <KitchenText>{label('unavailable')}</KitchenText>}
      </View>
      {tab === 'mine' && (jobs === null ? <ActivityIndicator color={colors.accent} />
        : jobs === 'error' ? <>
          <KitchenText kind="error">{label('errGeneral')}</KitchenText>
          <Action icon="refresh" label={label('refresh')} secondary onPress={() => { setJobs(null); setGeneration(n => n + 1); }} />
        </>
        : jobs.length === 0 ? <KitchenText>{label('none')}</KitchenText>
        : jobs.map(job => <Pressable key={job.id} accessibilityRole="button" style={s.card}
          onPress={() => router.push({ pathname: '/courier/[id]', params: { id: job.id } })}>
          <KitchenText>{label(courierStage(job.status), { name: job.to_name ?? '' })}</KitchenText>
          <KitchenText kind="muted">{[job.to_address, kitchenPrice(job.fee_egp, locale), job.reference].filter(Boolean).join(' · ')}</KitchenText>
        </Pressable>))}
    </ScrollView>
  </View>;
}
