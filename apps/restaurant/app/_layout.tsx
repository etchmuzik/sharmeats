import { expoTapSource, listenForNotificationTaps } from '@sharmeats/notification-taps';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import { Stack, useNavigationContainerRef, useRouter, type ErrorBoundaryProps } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { configureNotificationHandler, registerForPush } from '../src/push';
import { merchantAlertDestination } from '../src/orderAlert';
import { CoastalTypeProvider } from '../src/components/CoastalType';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../src/auth';
import { ToastProvider } from '../src/components/Toast';
import { ThemeProvider, ThemedStatusBar, useThemeColors } from '../src/themeProvider';
import { captureError, initCrashReporting } from '../src/lib/crash';
import { getSupabase, isSupabaseConfigured } from '../src/supabase';
import { ScreenErrorBoundary } from '../src/components/ScreenErrorBoundary';
import { LocaleProvider, useLocale } from '../src/locale';
import { syncLocaleToProfile } from '../src/localeSync';

export function ErrorBoundary(props: ErrorBoundaryProps) {
  // Expo Router replaces this layout, including its providers, on a root error.
  return (
    <LocaleProvider>
      <ScreenErrorBoundary {...props} />
    </LocaleProvider>
  );
}

// Boot crash reporting before the tree renders (no-op unless EXPO_PUBLIC_SENTRY_DSN
// is set). The restaurant kiosk runs whole shifts — a silent crash that drops the
// order queue must be reported, so this runs first.
initCrashReporting();

export default function RootLayout() {
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const sb = getSupabase();
    const receipt = Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener((notification) => {
      if (AppState.currentState !== 'active') return;
      const id = notification.request.content.data?.messageId;
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
      void sb.rpc('record_notification_received', { p_message_id: id }).then(({ error }) => {
        if (error && error.code !== 'PGRST202') captureError(error, { where: 'push.foregroundReceipt' });
      }, (error: unknown) => captureError(error, { where: 'push.foregroundReceipt' }));
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') sb.auth.startAutoRefresh();
      else sb.auth.stopAutoRefresh();
    });
    if (AppState.currentState === 'active') sb.auth.startAutoRefresh();
    return () => {
      receipt?.remove();
      sub.remove();
      sb.auth.stopAutoRefresh();
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <CoastalTypeProvider>
          <ThemeProvider>
            <LocaleProvider>
              <AuthProvider>
                <ToastProvider>
                  <ThemedStatusBar />
                  <RestaurantStack />
                </ToastProvider>
              </AuthProvider>
            </LocaleProvider>
          </ThemeProvider>
        </CoastalTypeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * The navigator, split out so it can read the active palette — the native
 * header is chrome the OS draws for us, so its colors have to be passed in
 * rather than styled by a child. Left in light, it would sit as a bright slab
 * above every dark screen. Titles come from the locale provider for the same
 * reason: the OS draws them, so they cannot be translated by a child.
 *
 * Native headers (native back + correct safe-area handling via
 * `contentInsetAdjustmentBehavior="automatic"`) on every screen a user
 * navigates *into*.
 *
 * `home` is the exception: its KitchenHeader carries brand identity, the
 * open/closed control and the chime toggle — state a title bar cannot express,
 * and which must stay pinned above the queue. It keeps its own chrome.
 * `index`/`signin` are full-bleed gates.
 */
function RestaurantStack() {
  const colors = useThemeColors();
  const { session, loading } = useAuth();
  const { t, preferredLocale } = useLocale();
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const handledTaps = useRef(new Set<string>());
  const profileId = session?.user.id;
  const localeWrites = useRef(Promise.resolve());
  useEffect(() => {
    if (!profileId || !preferredLocale) return;
    let active = true;
    let synced = false;
    const sync = () => {
      // A slow earlier write must finish before the latest choice reaches the server.
      localeWrites.current = localeWrites.current.then(async () => {
        if (active && !synced) synced = await syncLocaleToProfile(preferredLocale, profileId);
      });
    };
    sync();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') sync();
    });
    return () => {
      active = false;
      listener.remove();
    };
  }, [profileId, preferredLocale]);

  // Ask once on sign-in, including when a cold tap goes directly to a ticket.
  // Queue refreshes and navigation changes never initiate permission prompts.
  useEffect(() => {
    if (profileId) void registerForPush(profileId);
  }, [profileId]);

  useEffect(() => {
    if (Platform.OS === 'web' || !profileId) return;
    configureNotificationHandler();
    return listenForNotificationTaps(
      expoTapSource(navigation, AppState, Notifications),
      handledTaps.current,
      data => {
        if (typeof data.messageId === 'string' && isSupabaseConfigured()) {
          void getSupabase().rpc('record_notification_open', { p_message_id: data.messageId }).then(({ error }) => {
            if (error) captureError(error, { where: 'push.openReceipt' });
          }, (error: unknown) => captureError(error, { where: 'push.openReceipt' }));
        }
        const destination = merchantAlertDestination(data);
        if (destination) router.navigate(destination);
      },
      error => captureError(error, { where: 'restaurant.notificationTap' }),
    );
  }, [profileId, router, navigation]);

  // A protected route can only be selected after the persisted session has loaded.
  if (loading) return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg }}>
      <ActivityIndicator color={colors.accent} />
    </View>
  );

  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.bg },
        headerStyle: { backgroundColor: colors.masthead },
        headerLargeStyle: { backgroundColor: colors.masthead },
        headerLargeTitleStyle: { color: colors.mastheadText },
        headerTintColor: colors.mastheadText,
        headerTitleStyle: { color: colors.mastheadText, fontWeight: '700' },
        headerShadowVisible: false,
        statusBarStyle: 'light',
        headerBackButtonDisplayMode: 'minimal',
      }}
    >
      <Stack.Protected guard={!session}>
        <Stack.Screen name="index" options={{ headerShown: false, statusBarStyle: 'auto' }} />
        <Stack.Screen name="signin" options={{ headerShown: false, statusBarStyle: 'auto' }} />
      </Stack.Protected>
      <Stack.Protected guard={Boolean(session)}>
        <Stack.Screen name="home" options={{ headerShown: false, statusBarStyle: 'auto' }} />
        <Stack.Screen name="tier" options={{ title: t('nav.tier') }} />
        <Stack.Screen name="menu" options={{ title: t('nav.menu'), headerLargeTitle: true }} />
        <Stack.Screen name="kyc" options={{ title: t('nav.verification') }} />
        <Stack.Screen name="order/[id]" options={{ title: t('nav.order') }} />
        <Stack.Screen name="order/[id]/chat" options={{ title: t('nav.chat') }} />
      </Stack.Protected>
    </Stack>
  );
}
