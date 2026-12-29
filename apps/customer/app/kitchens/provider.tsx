import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { formatKitchenTime, kitchens } from '../../src/data/kitchens';
import { ProviderApplicationForm, type ProviderAction } from '../../src/kitchens/ProviderApplicationForm';
import { ProviderBatchForm } from '../../src/kitchens/ProviderBatchForm';
import { ProviderRequest } from '../../src/kitchens/ProviderRequest';
import { chefTimeUnavailable } from '../../src/kitchens/chefTimes';
import { KitchenText, useKitchenStyles } from '../../src/kitchens/Controls';
import { useProviderLanguage } from '../../src/kitchens/providerControls';
import { useSession } from '../../src/store/session';
import { ThemedStatusBar, useThemeColors } from '../../src/themeProvider';
import { ChefHoursEditor } from '../../src/kitchens/ChefHoursEditor';

type Workspace = Awaited<ReturnType<typeof kitchens.workspace>>;

export default function KitchenProviderScreen() {
  const { word, locale } = useProviderLanguage();
  const styles = useKitchenStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const signIn = () => router.replace('/signin?returnTo=kitchen-provider');
  const signedIn = useSession(s => s.isSignedIn && !!s.phone && s.phone !== 'guest');
  const identity = useSession(s => s.phone);
  const hydrated = useSession(s => s.hydrated);
  const [data, setData] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [mutationError, setMutationError] = useState<'save' | 'auth' | 'taken' | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const sequence = useRef(0);
  const locked = useRef(false);
  const refresh = useCallback(async (silent = false) => {
    const token = ++sequence.current;
    if (!silent) setLoading(true);
    setFailed(false);
    try {
      const current = await kitchens.workspace();
      if (token === sequence.current) {
        setData(current);
        setNow(Date.now());
      }
    } catch {
      if (token === sequence.current) {
        setData(null);
        setFailed(true);
      }
    } finally {
      if (token === sequence.current) setLoading(false);
    }
  }, []);
  useFocusEffect(useCallback(() => {
    setData(null);
    setFailed(false);
    setMutationError(null);
    if (!hydrated || !signedIn) return;
    void refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else if (state === 'background') {
        sequence.current += 1;
        setData(current => current ? { ...current, bookings: [] } : null);
      }
    });
    // Revalidate a dashboard left open during an account block.
    const timer = setInterval(() => {
      if (AppState.currentState === 'active' && !locked.current) void refresh(true);
    }, 60_000);
    return () => {
      clearInterval(timer);
      sequence.current += 1;
      listener.remove();
    };
  }, [refresh, hydrated, signedIn, identity]));

  useEffect(() => {
    if (!data) return;
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [data]);

  const perform: ProviderAction = async (operation, onSuccess) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMutationError(null);
    try {
      await operation();
      onSuccess?.();
    } catch (error) {
      const message = typeof error === 'object' && error && 'message' in error ? String(error.message) : '';
      setMutationError(chefTimeUnavailable(error) ? 'taken' :
        /DURABLE_ACCOUNT_REQUIRED|AUTH_REQUIRED|JWT expired/i.test(message) ? 'auth' : 'save');
    } finally {
      await refresh();
      locked.current = false;
      setBusy(false);
    }
  };
  const provider = data?.provider ?? null;
  const disabled = busy || loading || failed;
  return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    style={{ flex: 1, paddingTop: insets.top }}>
    <ThemedStatusBar />
    <ScrollView keyboardShouldPersistTaps="handled"
      refreshControl={signedIn ? <RefreshControl refreshing={loading && !!data} onRefresh={() => { if (!busy) void refresh(); }} /> : undefined}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: insets.bottom + 32, gap: 18 }}>
      <BackButton />
      <KitchenText kind="heading">{word('title')}</KitchenText>
      {!hydrated || (signedIn && loading && !data) ? <ActivityIndicator color={colors.ink} /> :
        !signedIn ? <PrimaryButton icon="signIn" label={word('signin')} onPress={signIn} /> :
        failed ? <View style={styles.stack}><KitchenText>{word('error')}</KitchenText>
          <PrimaryButton icon="refresh" label={word('retry')} onPress={() => void refresh()} />
          <PrimaryButton variant="secondary" icon="signIn" label={word('signin')} onPress={signIn} />
        </View> : null}
      {hydrated && signedIn && data?.access_blocked && <KitchenText kind="error">{word('blocked')}</KitchenText>}
      {hydrated && signedIn && data && !data.access_blocked && <>
        {provider && <View style={styles.stack}><KitchenText kind="heading">{provider.name}</KitchenText><KitchenText>{word(provider.status)}</KitchenText></View>}
        {mutationError === 'save' && <KitchenText kind="error">{word('saveError')}</KitchenText>}
        {mutationError === 'taken' && <KitchenText kind="error">{word('timeTaken')}</KitchenText>}
        {mutationError === 'auth' && <PrimaryButton icon="signIn" label={word('signin')} onPress={signIn} />}
        {(!provider || provider.status === 'rejected') &&
          <ProviderApplicationForm key={provider?.id ?? 'new'} existing={provider} busy={disabled} perform={perform} />}
        {provider?.status === 'approved' && <>
          {provider.offers_chef && <ChefHoursEditor key={provider.id} disabled={disabled} />}
          <KitchenText kind="heading">{word('requests')}</KitchenText>
          {data.bookings.length === 0 && <KitchenText>{word('noRequests')}</KitchenText>}
          {data.bookings.map(booking => <ProviderRequest key={booking.id} booking={booking} busy={disabled} perform={perform} now={now} />)}
          {provider.offers_meals && <>
            {data.batches.length > 0 && <KitchenText kind="heading">{word('offers')}</KitchenText>}
            {data.batches.map(batch => <View key={batch.id} style={styles.card}>
              <KitchenText kind="heading">{batch.title}</KitchenText>
              <KitchenText>{word('ready')} · {formatKitchenTime(batch.ready_at, locale)}</KitchenText>
              <KitchenText>{word('cutoff')} · {formatKitchenTime(batch.cutoff_at, locale)}</KitchenText>
              <KitchenText>{word('qty')} · {batch.portions_left} · {word('price')} · {batch.price_egp.toLocaleString(locale)}</KitchenText>
              {batch.max_per_customer != null &&
                <KitchenText>{word('customerLimit')} · {batch.max_per_customer.toLocaleString(locale)}</KitchenText>}
              {batch.closed || Date.parse(batch.cutoff_at) <= now ? <KitchenText>{word('closed')}</KitchenText> :
                <PrimaryButton icon="close" label={word('close')} variant="secondary" disabled={disabled} onPress={() => Alert.alert(word('close'), batch.title, [
                  { text: word('keep'), style: 'cancel' },
                  { text: word('close'), style: 'destructive', onPress: () => { void perform(() => kitchens.closeBatch(batch.id)); } },
                ])} />}
            </View>)}
            <ProviderBatchForm busy={disabled} perform={perform} />
          </>}
        </>}
        <PrimaryButton variant="secondary" icon="refresh" label={word('refresh')} disabled={busy || loading} onPress={() => void refresh()} />
      </>}
    </ScrollView>
  </KeyboardAvoidingView>;
}
