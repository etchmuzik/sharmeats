import { CustomerCanvas } from '../src/components/CustomerCanvas';
import { OrderAlertProvider } from '../src/components/OrderAlert';
import { useEffect } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useCart } from '../src/store/cart';
import { useSession } from '../src/store/session';
import { db, isBackendLive } from '../src/data';
import { getSupabase, isSupabaseConfigured } from '../src/data/supabase/client';
import { captureError, identifyUser, initAnalytics, track, setAnalyticsContext } from '../src/lib/analytics';
import { hydrateFxRates, refreshFxRates } from '../src/currency/rates';
import { claimAcquisition, initAcquisition } from '../src/lib/acquisition';
import { configureNotificationHandler, registerForPush, useNotificationRouting } from '../src/lib/push';
import { syncFavoriteItemsFromServer, syncFavoriteRestaurantsFromServer, syncFavoritesFromServer } from '../src/lib/favorites';
import { ScreenErrorBoundary } from '../src/components/ScreenErrorBoundary';
import { ThemeProvider, ThemedStatusBar, useThemeColors } from '../src/themeProvider';
import { useOrderActivity } from '../src/hooks/useOrderActivity';
import { useT } from '../src/i18n';

// App-wide safety net: any uncaught render error in any route degrades to a
// friendly retry screen (and is reported) instead of white-screening the app.
export { ScreenErrorBoundary as ErrorBoundary };

initAnalytics();
configureNotificationHandler();

export default function RootLayout() {
  const hydrateCart = useCart((s) => s.hydrate);
  const hydrateSession = useSession((s) => s.hydrate);
  const locale = useSession((s) => s.locale);
  const currency = useSession((s) => s.currency);
  const isSignedIn = useSession((s) => s.isSignedIn);
  const hydrated = useSession((s) => s.hydrated);

  // Route notification taps (order updates, chat, support) to the right screen.
  useNotificationRouting(hydrated);

  // Keep the properties attached to EVERY event in step with the session.
  // Registered centrally so no call site has to remember them, and so
  // analytics.ts never has to import the session store (circular, untestable).
  useEffect(() => {
    setAnalyticsContext({
      locale,
      currency,
      authState: isSignedIn ? 'signed_in' : 'anonymous',
    });
  }, [locale, currency, isSignedIn]);

  // Tie analytics/crash identity to the account — but only once PHONE-VERIFIED.
  // identifyUser() existed for months with zero call sites (the analytics
  // dictionary claimed this wiring; it did not exist), so every event stayed on
  // the device-scoped anonymous id forever. Watching isSignedIn here covers
  // both the OTP moment and cold starts of sessions signed in by older builds.
  // Anonymous Supabase sessions are deliberately NOT identified: their uid is
  // replaced when verification lands in an existing account, and identifying
  // the throwaway uid would split one person into two PostHog profiles.
  // Sign-out symmetry (posthog.reset) is already wired in identityTeardown.
  useEffect(() => {
    if (!hydrated || !isSignedIn) return;
    db.auth
      .currentUserId()
      .then((id) => {
        if (id) identifyUser(id);
      })
      .catch(() => {});
    // [P05-D] Attribution survives registration: bind this install's touches.
    void claimAcquisition();
  }, [hydrated, isSignedIn]);

  // app_opened is the head of the funnel, so it must not fire before the
  // context above is known -- an event with the wrong locale/currency is worse
  // than one that arrives a tick later. Waiting for `hydrated` also means it
  // fires once per launch rather than on every store change.
  useEffect(() => {
    if (!hydrated) return;
    track('app_opened');
  }, [hydrated]);

  useEffect(() => {
    hydrateCart();
    const sessionHydrated = hydrateSession();
    // [P05-B] Last-known server FX rates first (synchronous display never
    // waits on network), then a fresh fetch. Both are fire-and-forget: a
    // conversion hint must never delay startup or surface a network error.
    void hydrateFxRates().then(() => refreshFxRates());
    // [P05-D] Acquisition capture: initial URL, live links, organic default.
    void initAcquisition();
    // In live mode, ensure a real Supabase session exists before any screen
    // queries the backend (the server-authority RPCs require auth.uid()).
    // Anonymous sign-in is the zero-friction guest path; failures are logged
    // (not thrown) so the app still renders even if the provider is off.
    if (isBackendLive && isSupabaseConfigured()) {
      db.auth
        .ensureSession()
        .then(async () => {
          registerForPush();
          await sessionHydrated;
          void syncFavoritesFromServer();
        })
        // Send a sanitised diagnostic rather than logging a provider message:
        // auth/network errors can include customer or server-provided values.
        .catch((e) => captureError(e, { where: 'auth.ensureSession' }));
    }
  }, [hydrateCart, hydrateSession]);

  // Keep the Supabase access token fresh while the app is in the foreground and
  // pause refresh in the background (Supabase's recommended React Native pattern).
  // Pairs with the AsyncStorage adapter in client.ts so the persisted session is
  // both kept and continuously refreshed instead of silently expiring.
  useEffect(() => {
    // Match the ensureSession() effect's resilience: if the backend is off or
    // the Supabase env is incomplete, no-op instead of letting getSupabase()
    // throw synchronously out of this effect (which, with no error boundary
    // above the root layout, would crash the app on launch).
    if (!isBackendLive || !isSupabaseConfigured()) return;
    const sb = getSupabase();
    const receipt = Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener((notification) => {
      if (AppState.currentState !== 'active') return;
      const id = notification.request.content.data?.messageId;
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
      void sb.rpc('record_notification_received', { p_message_id: id }).then(({ error }) => {
        if (error && error.code !== 'PGRST202') captureError(error, { where: 'push.foregroundReceipt' });
      }, (error: unknown) => captureError(error, { where: 'push.foregroundReceipt' }));
    });
    const retryFavorites = () => {
      const state = useSession.getState();
      if (state.pendingFavoriteRemovals.length || state.favoriteIds.some(id => !state.syncedFavoriteIds.includes(id))) {
        void syncFavoriteRestaurantsFromServer();
      }
      if (state.pendingFavoriteItemRemovals.length || state.favoriteItemIds.some(id => !state.syncedFavoriteItemIds.includes(id))) {
        void syncFavoriteItemsFromServer();
      }
    };
    // React Native can reconnect while this screen stays foregrounded.
    const retryTimer = setInterval(() => {
      if (AppState.currentState === 'active') retryFavorites();
    }, 60_000);
    if (typeof window !== 'undefined') window.addEventListener?.('online', retryFavorites);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        sb.auth.startAutoRefresh();
        retryFavorites();
        void registerForPush();
      } else sb.auth.stopAutoRefresh();
    });
    if (AppState.currentState === 'active') sb.auth.startAutoRefresh();
    return () => {
      receipt?.remove();
      sub.remove();
      clearInterval(retryTimer);
      if (typeof window !== 'undefined') window.removeEventListener?.('online', retryFavorites);
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <OrderAlertProvider><RootNavigator /></OrderAlertProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * The navigator lives below ThemeProvider so `contentStyle` can read the active
 * palette. That background is what shows THROUGH during a screen transition and
 * behind an overscroll, so leaving it a hardcoded off-white flashed a white
 * frame on every push in dark mode.
 */
function RootNavigator() {
  useOrderActivity();
  const colors = useThemeColors();
  const t = useT();
  if (isBackendLive && !isSupabaseConfigured()) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: colors.bg }}>
        <ThemedStatusBar />
        <Text accessibilityRole="alert" style={{ color: colors.ink, fontSize: 18, textAlign: 'center' }}>
          {t('common.serviceUnavailable')}
        </Text>
      </View>
    );
  }
  return (
    <Stack
      screenLayout={({ route, children }) => route.name === 'index' ? children : <CustomerCanvas>{children}</CustomerCanvas>}
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="onboarding" />
      <Stack.Screen name="signin" />
      <Stack.Screen name="otp" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="restaurant/[id]" />
      <Stack.Screen name="item/[id]" options={{ presentation: 'modal' }} />
      <Stack.Screen name="checkout" />
      <Stack.Screen name="address/picker" options={{ presentation: 'modal' }} />
      <Stack.Screen name="address/add" options={{ presentation: 'modal' }} />
      <Stack.Screen name="payment/picker" options={{ presentation: 'modal' }} />
      <Stack.Screen name="order/[id]" />
      <Stack.Screen name="order/[id]/review" />
      <Stack.Screen name="order/[id]/chat" />
      <Stack.Screen name="courier/index" />
      <Stack.Screen name="courier/[id]" />
      <Stack.Screen name="settings" />
      <Stack.Screen name="settings/allergies" />
      <Stack.Screen name="help" />
      <Stack.Screen name="support" />
      <Stack.Screen name="edit-profile" />
      <Stack.Screen name="delete-account" />
    </Stack>
  );
}
