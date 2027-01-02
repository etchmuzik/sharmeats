import { EditorialTitle } from '../src/components/CoastalType';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  type AppStateStatus,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../src/auth';
import {
  getActiveJob,
  getEarnings,
  getMyDriver,
  getOffers,
  getUnsettledDeliveries,
  type UnsettledDelivery,
  respondToOffer,
  setOnline,
  subscribeOffers,
  type Assignment,
  type EarningsSummary,
  type Job,
} from '../src/jobs';
import {
  refreshLocationOnResume,
  startIdleHeartbeat,
  stopIdleHeartbeat,
  stopStreaming,
} from '../src/location';
import { unreadCount } from '../src/messages';
import { registerOfferAlerts, testOfferAlerts, unregisterPush, type OfferAlertStatus } from '../src/push';
import { font, radius, spacing } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';
import { Icon } from '../src/components/Icon';
import { useToast } from '../src/components/Toast';
import { LEGAL_URLS, openLegal } from '../src/legal';
import { OfferCard } from '../src/components/OfferCard';
import { OnlineToggle } from '../src/components/OnlineToggle';
import { ActiveJobCard } from '../src/components/ActiveJobCard';
import { EarningsGrid } from '../src/components/EarningsGrid';
import { DriverBrand } from '../src/components/DriverBrand';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AvatarButton } from '../src/components/AvatarButton';
import { ThemeToggle } from '../src/components/ThemeToggle';
import { notifyError, notifySuccess, tapLight, tapMedium } from '../src/lib/haptics';
import { LanguageToggle } from '../src/components/LanguageToggle';
import { useI18n } from '../src/i18n-context';
import { captureError } from '../src/lib/crash';
import { runDriverSignOut } from '../src/signOutFlow';
import { ensurePresenceDisclosure } from '../src/presenceDisclosure';
import { confirmDriverAction } from '../src/confirmDriverAction';
import { isReviewAccount } from '../src/driverAccess';
import { ReviewShift } from '../src/components/ReviewShift';

export default function Home() {
  const { session, signOut } = useAuth();
  if (!session) return null;
  // Branch before mounting any subscriptions, permissions or production reads.
  if (isReviewAccount(session.user)) {
    // A review account remains barred from the live app on every platform;
    // on the private rider build it cannot open a sample shift either.
    if (process.env.EXPO_PUBLIC_RIDER_PRIVATE_BUILD === '1') return <PrivateReviewBlocked onSignOut={signOut} />;
    return <ReviewShift key={session.user.id} onSignOut={signOut} />;
  }
  return <LiveHome key={session.user.id} />;
}

function PrivateReviewBlocked({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const { toast } = useToast();
  const [leaving, setLeaving] = useState(false);
  async function exit() {
    if (leaving) return;
    setLeaving(true);
    try { await onSignOut(); }
    catch { toast(t('common.connectionRetry'), 'error'); setLeaving(false); }
  }
  return <View style={{ flex: 1, paddingTop: insets.top + spacing.xl, paddingHorizontal: spacing.xl, backgroundColor: colors.bg }}>
    <Text accessibilityRole="alert" style={{ color: colors.ink, fontSize: font.sizes.lg }}>{t('signin.privateReviewBlocked')}</Text>
    <Pressable accessibilityRole="button" disabled={leaving} onPress={() => void exit()} style={{ marginTop: spacing.lg, paddingVertical: spacing.md }}>
      <Text style={{ color: colors.accentText, fontWeight: '600' }}>{leaving ? t('common.signOut') + '…' : t('common.signOut')}</Text>
    </Pressable>
  </View>;
}

function LiveHome() {
  const colors = useThemeColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signOut, session } = useAuth();
  const { toast } = useToast();
  const { direction, errorMessage, t, locale } = useI18n();

  const [driver, setDriver] = useState<Awaited<ReturnType<typeof getMyDriver>>>(null);
  const [online, setOnlineState] = useState(false);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [offerAlerts, setOfferAlerts] = useState<OfferAlertStatus | null>(null);
  const [checkingAlerts, setCheckingAlerts] = useState(false);
  const [offers, setOffers] = useState<Assignment[]>([]);
  // The assignment whose accept/decline RPC is in flight — locks that card's
  // buttons so a double-tap cannot fire a second driver_respond.
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [cashExpanded, setCashExpanded] = useState(false);
  const [unsettled, setUnsettled] = useState<UnsettledDelivery[]>([]);
  const [earnings, setEarnings] = useState<EarningsSummary | null>(null);
  const [unreadMsgs, setUnreadMsgs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // [H-BIZ1] true = a fetch failed (network), distinct from "not a driver".
  const [loadError, setLoadError] = useState(false);
  const onlineRef = useRef(false);
  const changingShift = useRef(false);

  const workRequest = useRef(0);
  const profileRequest = useRef(0);
  const refreshWork = useCallback(async (driverId: string) => {
    const request = ++workRequest.current;
    try {
      const [job, pending] = await Promise.all([getActiveJob(driverId), getOffers(driverId)]);
      if (request !== workRequest.current) return;
      setActiveJob(job);
      setDriver(current => current?.id === driverId && current.hasLiveJob !== Boolean(job)
        ? { ...current, hasLiveJob: Boolean(job) } : current);
      setOffers(pending);
      setLoadError(false);
    } catch (error) {
      if (request === workRequest.current) setLoadError(true);
      throw error;
    }
  }, []);

  const load = useCallback(async () => {
    const request = ++profileRequest.current;
    try {
      const d = await getMyDriver();
      if (request !== profileRequest.current) return;
      setDriver(d);
      if (!d) {
        ++workRequest.current;
        onlineRef.current = false;
        setOnlineState(false);
        setOffers([]);
        setActiveJob(null);
        setUnsettled([]);
        setLoadError(false);
        return;
      }
      // Android permission screens can foreground the app mid-toggle.
      // Do not overwrite a shift change with the previous server status.
      if (!changingShift.current) {
        const available = d.is_verified && d.status !== 'offline';
        setOnlineState(available);
        onlineRef.current = available;
      }
      await Promise.all([
        refreshWork(d.id),
        getUnsettledDeliveries(d.id).then((deliveries) => {
          if (request === profileRequest.current) setUnsettled(deliveries);
        }),
        getEarnings(d.id).then((summary) => {
          if (request === profileRequest.current) setEarnings(summary);
        }).catch((error) => captureError(error, { where: 'driver.home.earnings' })),
        unreadCount().then((count) => {
          if (request === profileRequest.current) setUnreadMsgs(count);
        }).catch(() => undefined),
      ]);
    } catch (error) {
      if (request !== profileRequest.current) return;
      captureError(error, { where: 'driver.home.load' });
      setLoadError(true);
    } finally {
      if (request === profileRequest.current) setLoading(false);
    }
  }, [refreshWork]);

  useEffect(() => () => {
    ++profileRequest.current;
    ++workRequest.current;
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // [H-DRV1] When the app returns to the foreground (e.g. the driver came back
  // from Google Maps after navigating), re-seed the authoritative position and
  // restart the location watcher if a stream is meant to be running. Foreground
  // watchPositionAsync stops emitting while backgrounded, so current_geo would
  // otherwise stay frozen at the pickup point for the whole ride.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        // Re-seed current_geo (status preserved — pass nothing).
        refreshLocationOnResume().catch(() => {});
        // If a delivery stream is active, refresh the active-job view so any
        // status change (or reassignment) while backgrounded is reflected.
        void load();
      }
    });
    return () => sub.remove();
  }, [load]);

  // [202 F-02] The heartbeat must also run for a driver who was ALREADY online
  // when the app opened — the common case after a force-quit or a phone
  // restart, where toggleOnline never fires. Mirrors the toggle: beat while
  // online, never while offline, and always clear on unmount so a backgrounded
  // screen cannot leave a timer running.
  useEffect(() => {
    if (online) {
      void startIdleHeartbeat().catch(async (error) => {
        // An "online" badge without a background presence channel is a false
        // promise: dispatch will age this driver out while the UI says ready.
        await setOnline(false).catch(() => undefined);
        onlineRef.current = false;
        setOnlineState(false);
        captureError(error, { where: 'driver.home.startPresence' });
        toast(errorMessage('location', error), 'error');
      });
    } else {
      void stopIdleHeartbeat().catch((error) => {
        captureError(error, { where: 'driver.home.stopPresence' });
      });
    }
    // Deliberately no unmount cleanup: navigating to history or an active job
    // must not silently take an online driver out of the dispatch pool.
  }, [errorMessage, online, toast]);

  // Live offer sync via Realtime (order_assignments), independent of push. Makes
  // a new offer appear the instant dispatch creates it even when the app is open
  // and push is disabled — the previous paths (focus/foreground/push-tap) left a
  // gap for an idle-but-open driver. Subscribes once we know the driver; the
  // subscription self-resyncs on (re)connect so nothing is missed across drops.
  useEffect(() => {
    if (!driver) return;
    const stop = subscribeOffers(driver.id, () => refreshWork(driver.id),
      () => onlineRef.current && AppState.currentState === 'active');
    return () => { ++workRequest.current; stop(); };
  }, [driver?.id, refreshWork]);

  // Tapping an alert when the queue is already open should refresh immediately.
  useEffect(() => {
    if (Platform.OS === 'web' || !driver || driver.suspended) return;
    let mounted = true;
    const register = async (prompt: boolean) => {
      const status = await registerOfferAlerts(prompt);
      if (mounted) setOfferAlerts(status);
    };
    void register(true);
    const resume = AppState.addEventListener('change', state => {
      if (state === 'active') void register(false);
    });
    const sub = Notifications.addNotificationResponseReceivedListener(response => {
      if (response.notification.request.content.data?.event === 'new_offer') void load();
    });
    return () => { mounted = false; resume.remove(); sub.remove(); };
  }, [load, driver?.id, driver?.suspended]);

  async function testAlerts() {
    if (checkingAlerts || !session || offerAlerts !== 'registered') return;
    setCheckingAlerts(true);
    try {
      const { status, result } = await testOfferAlerts(session.user.id);
      setOfferAlerts(status);
      if (status === 'disabled') toast(t('home.offerDisabled'), 'error');
      else toast(t(`alerts.test.${result}`), result === 'queued' || result === 'rate_limited' ? 'info' : 'error');
    } finally {
      setCheckingAlerts(false);
    }
  }

  async function recoverOfferAlerts() {
    if (checkingAlerts) return;
    setCheckingAlerts(true);
    try {
      if (offerAlerts === 'disabled') {
        await Linking.openSettings(); // The foreground listener rechecks on return.
      } else {
        const status = await registerOfferAlerts(false);
        setOfferAlerts(status);
        if (status === 'unavailable') toast(t('home.offerFallback'), 'error');
      }
    } catch (error) {
      captureError(error, { where: 'driver.home.offerSettings' });
      toast(t('home.offerSettingsHelp'), 'error');
    } finally {
      setCheckingAlerts(false);
    }
  }

  async function toggleOnline(next: boolean) {
    if (changingShift.current || !driver?.is_verified || activeJob || driver.hasLiveJob) return;
    changingShift.current = true;
    try {
      if (next) {
        const web = Platform.OS === 'web';
        const disclosed = await ensurePresenceDisclosure(() => confirmDriverAction(
          t('presence.title'), t(web ? 'tracking.browserBody' : 'presence.body'), t('presence.notNow'), t('common.continue'),
        ), web);
        if (!disclosed) return;
        // Obtain a fresh fix and establish background presence before showing
        // the driver as online. Wait for the actual database status as well.
        await startIdleHeartbeat('request');
        await setOnline(true);
      } else {
        await setOnline(false);
        await stopIdleHeartbeat();
        await stopStreaming();
      }
      tapMedium();
      onlineRef.current = next;
      setOnlineState(next);
      await load();
    } catch (e) {
      if (next) {
        await stopIdleHeartbeat().catch(() => undefined);
        await setOnline(false).catch(() => undefined);
      }
      captureError(e, { where: 'driver.home.toggleOnline', next });
      notifyError();
      toast(errorMessage('online', e), 'error');
      // An offline request may have committed before the response was lost.
      // Re-read the server instead of sending a contradictory online request.
      changingShift.current = false;
      await load();
    } finally {
      changingShift.current = false;
    }
  }

  // Unregister this device's push token before signing out so the next driver on
  // the same device doesn't receive the previous account's offers.
  async function handleSignOut() {
    const result = await runDriverSignOut({
      stopPresence: async () => {
        await stopIdleHeartbeat();
        if (driver && onlineRef.current && !activeJob && !driver.hasLiveJob) await setOnline(false);
      },
      stopStreaming,
      unregisterPush,
      signOut,
    });
    if (!result.authSignedOut) {
      captureError(result.authError, { where: 'driver.home.signOut' });
      toast(t('common.connectionRetry'), 'error');
      return;
    }
    if (!result.pushRevoked || result.cleanupFailures.length > 0) {
      captureError(new Error('Driver device cleanup was incomplete'), {
        where: 'driver.home.signOut.cleanup',
        failures: result.cleanupFailures,
        pushRevoked: result.pushRevoked,
      });
    }
    router.replace('/signin');
  }

  async function accept(a: Assignment) {
    if (respondingId) return; // a response is already in flight
    setRespondingId(a.id);
    try {
      await respondToOffer(a.id, true);
      notifySuccess();
      await load();
      router.push(`/job/${a.order_id}`);
    } catch (e) {
      // A silently-failed accept could cost the driver a job — always surface it.
      captureError(e, {
        where: 'driver.home.acceptOffer',
        assignmentId: a.id,
        orderId: a.order_id,
      });
      notifyError();
      toast(errorMessage('offerAccept', e), 'error');
      await load();
    } finally {
      setRespondingId(null);
    }
  }

  async function reject(a: Assignment) {
    if (respondingId) return;
    setRespondingId(a.id);
    try {
      await respondToOffer(a.id, false);
      setOffers((prev) => prev.filter((o) => o.id !== a.id));
    } catch (e) {
      captureError(e, {
        where: 'driver.home.declineOffer',
        assignmentId: a.id,
        orderId: a.order_id,
      });
      notifyError();
      toast(errorMessage('offerDecline', e), 'error');
      await load();
    } finally {
      setRespondingId(null);
    }
  }

  // The countdown reached zero: dispatch_sweep has already expired this offer
  // server-side, so we just drop it locally — no reject RPC (that would send a
  // spurious decline). The Realtime subscription also refetches on the expiring
  // UPDATE, so this is belt-and-suspenders.
  function dismissOffer(assignmentId: string) {
    setOffers((prev) => prev.filter((o) => o.id !== assignmentId));
  }

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }

  // [H-BIZ1] A fetch failed (network) — offer a retry rather than the terminal
  // "not a registered driver" screen. Only show "not registered" when the load
  // SUCCEEDED and there genuinely is no driver row.
  if (!driver && loadError) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xxl, paddingTop: insets.top + spacing.xxl, paddingBottom: insets.bottom + spacing.xxl, gap: spacing.sm }}
        style={{ flex: 1, backgroundColor: colors.bg }}
      >
        <Text style={{ fontSize: font.sizes.xl, fontWeight: '700', color: colors.ink, textAlign: 'center', writingDirection: direction.writingDirection }}>
          {t('home.profileLoadTitle')}
        </Text>
        <Text style={{ color: colors.ink2, textAlign: 'center', writingDirection: direction.writingDirection }}>
          {t('home.profileLoadBody')}
        </Text>
        <Pressable
          onPress={() => {
            setLoading(true);
            load();
          }}
          accessibilityRole="button"
          accessibilityLabel={t('home.retryA11y')}
          style={{ marginTop: spacing.lg, minHeight: 48, justifyContent: 'center', backgroundColor: colors.accent, borderRadius: radius.lg, borderCurve: 'continuous', paddingHorizontal: spacing.xl }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{t('common.retry')}</Text>
        </Pressable>
        <Pressable onPress={handleSignOut} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md }}>
          <Text style={{ color: colors.ink3, fontWeight: '600' }}>{t('common.signOut')}</Text>
        </Pressable>
      </ScrollView>
    );
  }

  if (!driver) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xxl, paddingTop: insets.top + spacing.xxl, paddingBottom: insets.bottom + spacing.xxl, gap: spacing.sm }}
        style={{ flex: 1, backgroundColor: colors.bg }}
      >
        <Text style={{ fontSize: font.sizes.xl, fontWeight: '700', color: colors.ink, textAlign: 'center', writingDirection: direction.writingDirection }}>
          {t('home.notRegisteredTitle')}
        </Text>
        <Text style={{ color: colors.ink2, textAlign: 'center', writingDirection: direction.writingDirection }}>
          {t('home.notRegisteredBody')}
        </Text>
        <Pressable onPress={handleSignOut} accessibilityRole="button" style={{ marginTop: spacing.lg, minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md }}>
          <Text style={{ color: colors.accentText, fontWeight: '600' }}>{t('common.signOut')}</Text>
        </Pressable>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{
        width: '100%', maxWidth: 680, alignSelf: 'center',
        paddingTop: insets.top + spacing.md, paddingBottom: insets.bottom + spacing.xxxl,
        direction: direction.direction,
      }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={colors.accent}
          onRefresh={async () => {
            setRefreshing(true);
            await load();
            setRefreshing(false);
          }}
        />
      }
    >
      <View style={{ paddingHorizontal: spacing.xl, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <DriverBrand />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <LanguageToggle />
          <ThemeToggle />
        </View>
      </View>
      <EditorialTitle accessibilityRole="header" style={{ marginHorizontal: spacing.xl, marginTop: spacing.md, fontSize: 43, fontWeight: '800', letterSpacing: -1.3, color: colors.ink, textAlign: direction.textAlign }}>
        {t('nav.deliveries')}
      </EditorialTitle>
      <View style={{ marginHorizontal: spacing.xl, marginVertical: spacing.md, flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
        <AvatarButton name={driver.name} />
        <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
          <Text selectable style={{ color: colors.ink, fontSize: font.sizes.lg, fontWeight: '700', textAlign: direction.textAlign }}>
            {driver.name || t('common.driver')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
            {!!driver.vehicle && <Text style={{ color: colors.ink2, fontSize: font.sizes.sm }}>{driver.vehicle}</Text>}
            {driver.rating != null && <><Icon name="star" size={13} color={colors.star} /><Text style={{ color: colors.ink2, fontSize: font.sizes.sm }}>{driver.rating}</Text></>}
            {!driver.is_verified && !driver.suspended && <Text style={{ color: colors.amberText, fontSize: font.sizes.sm }}>{t('home.pendingVerification')}</Text>}
          </View>
        </View>
      </View>
      {loadError && (
        <Pressable onPress={load} accessibilityRole="button" style={{ padding: spacing.md }}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.amberText, textAlign: 'center' }}>
            {t('home.workStale')} · {t('common.retry')}
          </Text>
        </Pressable>
      )}
      {!driver.is_verified ? (
        <View style={{ marginHorizontal: spacing.xl, marginBottom: spacing.lg, padding: spacing.lg, borderRadius: radius.lg, backgroundColor: colors.amberSoft }}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.amberText, textAlign: direction.textAlign }}>
            {t(driver.suspended ? 'home.suspended' : 'home.documentsFirst')}
          </Text>
          {!driver.suspended && <QuickLink icon="document" label={t('home.verificationDocuments')} onPress={() => router.push('/kyc')} />}
        </View>
      ) : !activeJob && !driver.hasLiveJob ? (
        <OnlineToggle online={online} verified={driver.is_verified} onToggle={toggleOnline} />
      ) : null}

      {activeJob && (
        <ActiveJobCard
          job={activeJob}
          unreadMsgs={unreadMsgs}
          onOpen={() => router.push(`/job/${activeJob.id}`)}
          onOpenChat={() => router.push(`/job/${activeJob.id}/chat`)}
        />
      )}

      {/* Offers */}
      {driver.is_verified && !activeJob && <View style={{ paddingHorizontal: spacing.xl }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.sm, marginBottom: spacing.md }}>
          <Text accessibilityRole="header" style={{ fontSize: font.sizes.xxl, fontWeight: '700', color: colors.ink, textAlign: direction.textAlign }}>
            {offers.length > 0 ? t('home.newOffers', { count: offers.length }) : t('home.deliveryOffers')}
          </Text>
          {offerAlerts === 'registered' && session && (
            <Pressable testID="driver-test-alerts" accessibilityRole="button" accessibilityHint={t('alerts.testHint')}
              disabled={checkingAlerts} accessibilityState={{ disabled: checkingAlerts, busy: checkingAlerts }} onPress={testAlerts}
              style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
              {checkingAlerts ? <ActivityIndicator color={colors.accentText} /> : <Icon name="bell" size={17} color={colors.accentText} />}
              <Text style={{ color: colors.accentText, fontSize: font.sizes.sm, fontWeight: '700', flexShrink: 1 }}>{t('alerts.test')}</Text>
            </Pressable>
          )}
        </View>
        {offers.length === 0 && (offerAlerts === 'disabled' || offerAlerts === 'unavailable') && (
          <View style={{ marginBottom: spacing.md, paddingHorizontal: spacing.md, paddingTop: spacing.md, backgroundColor: colors.amberSoft, borderRadius: radius.lg }}>
            <Text accessibilityLiveRegion="polite" style={{ color: colors.amberText, textAlign: direction.textAlign }}>
              {t(offerAlerts === 'disabled' ? 'home.offerDisabled' : 'home.offerFallback')}
            </Text>
            <Pressable accessibilityRole="button" disabled={checkingAlerts} onPress={recoverOfferAlerts}
              accessibilityState={{ disabled: checkingAlerts, busy: checkingAlerts }}
              style={{ minHeight: 48, justifyContent: 'center' }}>
              <Text style={{ color: colors.ink, fontWeight: '700', textAlign: direction.textAlign }}>
                {t(offerAlerts === 'disabled' ? 'home.offerSettings' : 'home.retryAlerts')}
              </Text>
            </Pressable>
          </View>
        )}
        {offers.length === 0 && (
          <View
            accessible
            accessibilityLabel={t(online ? 'home.onlineEmptyA11y' : 'home.offlineEmptyA11y')}
            style={{ padding: spacing.lg, backgroundColor: colors.bgSoft, borderRadius: radius.xl, flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}
          >
            <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: online ? colors.accentSoft : colors.sand, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={online ? 'bell' : 'quiet'} size={20} color={online ? colors.accentDark : colors.ink2} />
            </View>
            <View style={{ flex: 1, gap: spacing.xs }}>
              <Text style={{ color: colors.ink, fontSize: font.sizes.lg, fontWeight: '700', textAlign: direction.textAlign }}>
                {t(online ? 'home.waitingOffers' : 'home.offersPaused')}
              </Text>
              <Text style={{ color: colors.ink2, fontSize: font.sizes.base, textAlign: direction.textAlign }}>
                {t(online ? 'home.onlineEmptyBody' : 'home.offlineEmptyBody')}
              </Text>
            </View>
          </View>
        )}
        {offers.map((o) => (
          <OfferCard
            key={o.id}
            offer={o}
            responding={respondingId === o.id}
            onAccept={() => accept(o)}
            onDecline={() => reject(o)}
            onExpire={() => dismissOffer(o.id)}
          />
        ))}
      </View>}

      {unsettled.length > 0 && <View style={{ marginHorizontal: spacing.xl, marginVertical: spacing.md, gap: spacing.xs }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: cashExpanded }}
          onPress={() => setCashExpanded(value => !value)}
          style={{ minHeight: 48, justifyContent: 'center', padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.bgSoft }}>
          <Text style={{ color: colors.ink, fontSize: font.sizes.lg, fontWeight: '700', textAlign: direction.textAlign }}>
            {t('home.cashSummary', {
              count: unsettled.length.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-EG'),
              amount: unsettled.reduce((sum, row) => sum + row.total_egp, 0).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-EG'),
            })}
          </Text>
          <Text style={{ color: colors.accentText, textAlign: direction.textAlign }}>
            {t(cashExpanded ? 'home.hideCollections' : 'home.reviewCollections')}
          </Text>
        </Pressable>
        {cashExpanded && unsettled.map((order) => (
          <Pressable key={order.id} onPress={() => router.push(`/job/${order.id}`)} accessibilityRole="button"
            style={{ minHeight: 48, padding: spacing.md, justifyContent: 'center', borderRadius: radius.lg, backgroundColor: colors.surface }}>
            <Text style={{ color: colors.accentText, fontWeight: '700', textAlign: direction.textAlign }}>
              {t('home.unsettled')} · {order.short_code} · {order.total_egp} {t('common.egp')}
            </Text>
          </Pressable>
        ))}
      </View>}
      {earnings && <EarningsGrid earnings={earnings} />}
      <View style={{ marginHorizontal: spacing.xl, marginTop: spacing.xxl }}>
        <Text accessibilityRole="header" style={{ color: colors.ink, fontSize: font.sizes.xxl, fontWeight: '700', marginBottom: spacing.sm, textAlign: direction.textAlign }}>{t('home.account')}</Text>
        <QuickLink icon="history" label={t('home.deliveryHistory')} onPress={() => router.push('/history')} />
        <QuickLink icon="trophy" label={t('home.myTier')} onPress={() => router.push('/tier')} />
        {driver.is_verified && !activeJob && <QuickLink icon="document" label={t('home.verificationDocuments')} onPress={() => router.push('/kyc')} />}
      </View>

      {/* Legal */}
      <View style={{ marginTop: spacing.xxl, paddingHorizontal: spacing.xl }}>
        <Text style={{ fontSize: font.sizes.sm, fontWeight: '700', color: colors.ink2, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: spacing.xs }}>
          {t('common.legal')}
        </Text>
        <Pressable
          onPress={() => openLegal(LEGAL_URLS.terms)}
          accessibilityRole="link"
          accessibilityLabel={t('common.terms')}
          style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
        >
          <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600', textAlign: direction.textAlign }}>{t('common.terms')}</Text>
          <Icon name={direction.direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
        </Pressable>
        <View style={{ height: 1, backgroundColor: colors.line }} />
        <Pressable
          onPress={() => openLegal(LEGAL_URLS.privacy)}
          accessibilityRole="link"
          accessibilityLabel={t('common.privacy')}
          style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
        >
          <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600', textAlign: direction.textAlign }}>{t('common.privacy')}</Text>
          <Icon name={direction.direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
        </Pressable>
        <View style={{ height: 1, backgroundColor: colors.line }} />
        <Pressable
          onPress={() => openLegal(LEGAL_URLS.support)}
          accessibilityRole="link"
          accessibilityLabel={t('common.support')}
          style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
        >
          <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600', textAlign: direction.textAlign }}>{t('common.support')}</Text>
          <Icon name={direction.direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
        </Pressable>
        <View style={{ height: 1, backgroundColor: colors.line }} />
        <Pressable
          onPress={() => openLegal(LEGAL_URLS.deleteAccount)}
          accessibilityRole="link"
          accessibilityLabel={t('common.deleteAccount')}
          style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48 }}
        >
          <Text style={{ flex: 1, color: colors.ink, fontSize: font.sizes.lg, fontWeight: '600', textAlign: direction.textAlign }}>{t('common.deleteAccount')}</Text>
          <Icon name={direction.direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={colors.ink3} />
        </Pressable>
      </View>

      <Pressable
        onPress={handleSignOut}
        accessibilityRole="button"
        accessibilityLabel={t('common.signOut')}
        style={{ marginTop: spacing.xl, marginHorizontal: spacing.xl, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ color: colors.ink3, fontSize: font.sizes.base, fontWeight: '600' }}>{t('common.signOut')}</Text>
      </Pressable>
    </ScrollView>
  );
}

/** A labelled row that pushes a secondary screen. 48pt target, chevron affordance. */
function QuickLink({
  icon,
  label,
  onPress,
}: {
  icon: 'history' | 'trophy' | 'document';
  label: string;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  const { direction } = useI18n();

  return (
    <Pressable
      onPress={() => {
        tapLight();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        minHeight: 52,
        borderBottomWidth: 1, borderBottomColor: colors.line,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Icon name={icon} size={20} color={colors.accentDark} />
      <Text style={{ flex: 1, color: colors.ink, fontWeight: '600', fontSize: font.sizes.lg, textAlign: direction.textAlign }}>
        {label}
      </Text>
      <Icon name={direction.direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={14} color={colors.accentText} />
    </Pressable>
  );
}
