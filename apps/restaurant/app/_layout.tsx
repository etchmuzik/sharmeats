import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { configureNotificationHandler, registerForPush } from '../src/push';
import { merchantAlertOrderId } from '../src/orderAlert';
import { CoastalTypeProvider } from '../src/components/CoastalType';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../src/auth';
import { ToastProvider } from '../src/components/Toast';
import { ThemeProvider, ThemedStatusBar, useThemeColors } from '../src/themeProvider';
import { initCrashReporting } from '../src/lib/crash';
import { getSupabase, isSupabaseConfigured } from '../src/supabase';
import { ScreenErrorBoundary } from '../src/components/ScreenErrorBoundary';
import { LocaleProvider, useLocale } from '../src/locale';

export { ScreenErrorBoundary as ErrorBoundary };

// Boot crash reporting before the tree renders (no-op unless EXPO_PUBLIC_SENTRY_DSN
// is set). The restaurant kiosk runs whole shifts — a silent crash that drops the
// order queue must be reported, so this runs first.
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
  const { session } = useAuth();
  const { t } = useLocale();
  const router = useRouter();
  const lastNotification = useRef<string | null>(null);
  const profileId = session?.user.id;
  useEffect(() => {
    if (Platform.OS === 'web' || !profileId) return;
    configureNotificationHandler();
    void registerForPush();
    const openNotification = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const { identifier, content } = response.notification.request;
      if (identifier === lastNotification.current) return;
      const orderId = merchantAlertOrderId(content.data);
      if (!orderId) return;
      router.navigate({ pathname: '/order/[id]', params: { id: orderId } });
      lastNotification.current = identifier;
      Notifications.clearLastNotificationResponse();
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(openNotification);
    openNotification(Notifications.getLastNotificationResponse());
    return () => subscription.remove();
  }, [profileId, router]);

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
