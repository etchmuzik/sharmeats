import { expoTapSource, listenForNotificationTaps } from '@sharmeats/notification-taps';
import { flushPendingProofs } from '../src/pendingProofs';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import { Stack, useNavigationContainerRef, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { configureNotificationHandler } from '../src/push';
import { liveDriverProfileId } from '../src/driverAccess';
import { driverAlertDestination } from '../src/orderAlert';
import { CoastalTypeProvider } from '../src/components/CoastalType';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../src/auth';
import { ToastProvider } from '../src/components/Toast';
import { ThemeProvider, ThemedStatusBar, useThemeColors } from '../src/themeProvider';
import { captureError, initCrashReporting } from '../src/lib/crash';
import { getSupabase, isSupabaseConfigured } from '../src/supabase';
import { ScreenErrorBoundary } from '../src/components/ScreenErrorBoundary';
import { LanguageProvider, useI18n } from '../src/i18n-context';
import '../src/backgroundLocationTask';
import { stopIdleHeartbeat, stopStreaming } from '../src/location';

export { ScreenErrorBoundary as ErrorBoundary };

// Boot crash reporting before the tree renders (no-op unless EXPO_PUBLIC_SENTRY_DSN
// is set). The driver app runs unattended mid-delivery — a silent crash is the
// worst blind spot, so this runs first.
initCrashReporting();

export default function RootLayout() {
  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    const sb = getSupabase();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') sb.auth.startAutoRefresh();
      else sb.auth.stopAutoRefresh();
    });
    if (AppState.currentState === 'active') sb.auth.startAutoRefresh();
    return () => {
      sub.remove();
      sb.auth.stopAutoRefresh();
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <CoastalTypeProvider>
          <ThemeProvider>
            <LanguageProvider>
              <AuthProvider>
                <ToastProvider>
                  <ThemedStatusBar />
                  <DriverStack />
                </ToastProvider>
              </AuthProvider>
            </LanguageProvider>
          </ThemeProvider>
        </CoastalTypeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * The navigator, split out so it can read the active palette and locale — the
 * native header is chrome the OS draws for us, so its colors and titles have to
 * be passed in rather than styled by a child. Left in light, it would sit as a
 * bright slab above every dark screen.
 *
 * Detail screens use native headers and back gestures. The sign-in gate and
 * the home screen draw their own headers and account for safe-area insets.
 */
function DriverStack() {
  const colors = useThemeColors();
  const { session, loading } = useAuth();
  const { locale, t } = useI18n();
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const handledTaps = useRef(new Set<string>());
  // A review account has an authenticated home screen but no live profile.
  const profileId = liveDriverProfileId(session?.user);
  useEffect(() => {
    if (Platform.OS === 'web' || !profileId) return;
    const sb = getSupabase();
    const receipt = Notifications.addNotificationReceivedListener((notification) => {
      if (AppState.currentState !== 'active') return;
      const id = notification.request.content.data?.messageId;
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
      void sb.rpc('record_notification_received', { p_message_id: id }).then(({ error }) => {
        if (error && error.code !== 'PGRST202') captureError(error, { where: 'push.foregroundReceipt' });
      }, (error: unknown) => captureError(error, { where: 'push.foregroundReceipt' }));
    });
    configureNotificationHandler();
    // Home registers this installation once the server confirms rider access.
    const stopTaps = listenForNotificationTaps(
      expoTapSource(navigation, AppState, Notifications),
      handledTaps.current,
      data => {
        if (typeof data.messageId === 'string' && isSupabaseConfigured()) {
          void getSupabase().rpc('record_notification_open', { p_message_id: data.messageId }).then(({ error }) => {
            if (error) captureError(error, { where: 'push.openReceipt' });
          }, (error: unknown) => captureError(error, { where: 'push.openReceipt' }));
        }
        const destination = driverAlertDestination(data);
        if (destination) router.navigate(destination);
      },
      error => captureError(error, { where: 'driver.notificationTap' }),
    );
    return () => {
      stopTaps();
      receipt.remove();
      Notifications.setNotificationHandler(null);
    };
  }, [profileId, router, navigation]);

  useEffect(() => {
    if (!profileId) return;
    const retry = () => {
      if (AppState.currentState !== 'background') void flushPendingProofs(profileId).catch(() => {
        // The capture remains private and queued. A later active tick retries it.
      });
    };
    retry();
    const timer = setInterval(retry, 60_000);
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    return () => { clearInterval(timer); foreground.remove(); };
  }, [profileId]);

  useEffect(() => {
    if (loading || profileId) return;
    // Covers expiry/revocation and cold-start logout, not only the Home button.
    void (async () => {
      await stopIdleHeartbeat().catch(() => undefined);
      await stopStreaming().catch(() => undefined);
    })();
  }, [loading, profileId]);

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
        headerStyle: { backgroundColor: colors.harbor },
        headerLargeStyle: { backgroundColor: colors.harbor },
        headerLargeTitleStyle: { color: colors.onHarbor },
        headerTintColor: colors.onHarbor,
        headerTitleStyle: { color: colors.onHarbor, fontWeight: '700' },
        // Native-stack does not expose a safe right-aligned title on iOS.
        // Centering Arabic keeps the title visually balanced on Android and
        // preserves native title/back gestures without forceRTL or a restart.
        headerTitleAlign: locale === 'ar' ? 'center' : undefined,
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
        <Stack.Screen
          name="home"
          options={{
            title: t('nav.deliveries'),
            headerShown: false, statusBarStyle: 'auto',
          }}
        />
      </Stack.Protected>
      <Stack.Protected guard={Boolean(profileId)}>
        <Stack.Screen name="job/[id]" options={{ title: t('nav.delivery') }} />
        <Stack.Screen name="job/[id]/chat" options={{ title: t('nav.chat') }} />
        <Stack.Screen
          name="history"
          options={{ title: t('nav.history'), headerLargeTitle: true }}
        />
        <Stack.Screen name="tier" options={{ title: t('nav.tier') }} />
        <Stack.Screen name="kyc" options={{ title: t('nav.verification') }} />
      </Stack.Protected>
    </Stack>
  );
}
