import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { advance, canShowLastJob, collectCod, completeCodDelivery, fetchJob, subscribeJob, type Job } from '../../src/jobs';
import { getPendingProof, putPendingProof, removePendingProof } from '../../src/pendingProofStorage';
import { isProofRequired, recordProof } from '../../src/proofOfDelivery';
import { isStreaming, startStreaming, stopStreaming } from '../../src/location';
import { parseWkbPoint } from '../../src/geo';
import { openDirections } from '../../src/navigation';
import { confirmDriverAction } from '../../src/confirmDriverAction';
import { dialablePhone } from '../../src/dialablePhone';
import { font, radius, spacing } from '../../src/theme';
import { useThemeColors } from '../../src/themeProvider';
import { Icon } from '../../src/components/Icon';
import { useToast } from '../../src/components/Toast';
import { useI18n } from '../../src/i18n-context';
import { jobPaymentLabel } from '../../src/jobPayment';
import { deliveryStatusKey } from '../../src/i18n';
import { DriverHandoffPanel } from '../../src/components/DriverHandoffPanel';
import { DeliveryAction } from '../../src/components/DeliveryAction';
import { DeliveryOverview, beforePickup } from '../../src/components/DeliveryOverview';
import { captureError } from '../../src/lib/crash';
import { useAuth } from '../../src/auth';

export default function JobScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const profileId = useAuth().session?.user.id;
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { direction, errorMessage, t } = useI18n();
  const [job, setJob] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const handoffWriting = useRef(false);
  const advancing = useRef(false);
  // Captures survive restarts. Upload is eligible after the server confirms delivery.
  const [proof, setProof] = useState<(NonNullable<Awaited<ReturnType<typeof getPendingProof>>> & { profileId: string }) | null>(null);
  const [capturing, setCapturing] = useState(false);
  const trackingErrorShown = useRef(false);

  const readRequest = useRef(0);
  const refresh = useCallback(async () => {
    if (!id || !profileId) return;
    const request = ++readRequest.current;
    try {
      const current = await fetchJob(id, profileId);
      if (request !== readRequest.current) return;
      setJob(current);
      setLoadError(null);
      if (isStreaming(id) && current?.status !== 'picked_up' && current?.status !== 'out_for_delivery') {
        await stopStreaming();
      }
    } catch (error) {
      if (request !== readRequest.current) return;
      if (!canShowLastJob(error)) setJob(null);
      captureError(error, { where: 'driver.job.load', orderId: id });
      setLoadError(errorMessage('jobUpdate', error));
      throw error;
    } finally {
      if (request === readRequest.current) setLoading(false);
    }
  }, [errorMessage, id, profileId]);
  const load = useCallback(() => refresh().catch(() => undefined), [refresh]);

  useEffect(() => {
    setJob(null);
    setProof(null);
    setLoadError(null);
    setLoading(true);
    if (!id || !profileId) return;
    let mounted = true;
    void getPendingProof(profileId, id).then(saved => {
      if (mounted && saved) setProof(current => current?.profileId === profileId && current.orderId === id && current.capturedAt >= saved.capturedAt ? current : { ...saved, profileId });
    }).catch(() => { if (mounted) toast(t('proof.restoreFailed'), 'error'); });
    void load();
    const unsubscribe = subscribeJob(id, refresh);
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => {
      mounted = false;
      ++readRequest.current;
      unsubscribe();
      foreground.remove();
    };
  }, [id, profileId, load, refresh, t, toast]);

  // Ensure streaming matches the job state when the screen mounts/updates:
  // stream between picked_up and out_for_delivery; stop once delivered/terminal.
  useEffect(() => {
    if (!job || !id) return;
    const shouldStream = job.status === 'picked_up' || job.status === 'out_for_delivery';
    if (shouldStream) {
      startStreaming(id).catch((error) => {
        if (trackingErrorShown.current) return;
        trackingErrorShown.current = true;
        captureError(error, {
          where: 'driver.job.resumeLocation',
          orderId: id,
        });
        toast(errorMessage('location', error), 'error');
      });
    } else {
      stopStreaming().catch(() => {});
    }
  }, [errorMessage, job?.status, id, toast]);

  const doAdvance = useCallback(
    async (next: Job['status']) => {
      if (!id || !profileId || advancing.current || job?.handoffIssueId || (next === 'picked_up' && job?.pickupOnHold)) return;
      advancing.current = true;
      setBusy(true);
      try {
        // Give the driver a prominent disclosure immediately before Android/iOS
        // asks for background access. Do not advance to picked_up if tracking
        // cannot start: the customer and dispatch would otherwise see stale GPS.
        if (next === 'picked_up') {
          // A missed hold or reassignment must not lead to a GPS prompt or pickup.
          const current = await fetchJob(id, profileId);
          if (!current || current.pickupOnHold || current.handoffIssueId || current.status !== 'ready') {
            await load();
            const message = !current ? 'job.assignmentChanged' : current.pickupOnHold ? 'job.pickupHoldHint'
              : current.handoffIssueId ? 'job.handoffHold' : 'job.statusChanged';
            toast(t(message), 'error');
            return;
          }
          const accepted = await confirmDriverAction(
            t('tracking.title'),
            t(Platform.OS === 'web' ? 'tracking.browserBody' : 'tracking.body'),
            t('tracking.notNow'),
            t('common.continue'),
          );
          if (!accepted) return;
          try {
            await startStreaming(id, 'request');
          } catch (error) {
            captureError(error, {
              where: 'driver.job.startLocation',
              orderId: id,
            });
            toast(errorMessage('location', error), 'error');
            return;
          }
        }
        await advance(id, next);
        await load();
      } catch (e) {
        captureError(e, {
          where: 'driver.job.advance',
          orderId: id,
          nextStatus: next,
        });
        toast(errorMessage('jobUpdate', e), 'error');
        if (next === 'picked_up' && isStreaming(id)) {
          await stopStreaming().catch((error) => captureError(error, { where: 'driver.job.stopUnconfirmedPickup' }));
        }
        await load();
      } finally {
        advancing.current = false;
        setBusy(false);
      }
    },
    [errorMessage, id, profileId, job?.pickupOnHold, job?.handoffIssueId, load, t, toast],
  );

  const capturePhoto = useCallback(async () => {
    if (!id || !profileId) return;
    setCapturing(true);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          t('proof.cameraNeededTitle'),
          t('proof.cameraNeededBody'),
        );
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        // 0.6 keeps a doorway legible while staying well inside the bucket's
        // 5 MB ceiling on a slow connection.
        quality: 0.6,
      });
      if (result.canceled || !result.assets?.[0]?.uri) return;
      const asset = result.assets[0];
      const saved = await putPendingProof(profileId, id, {
        uri: asset.uri, mime: asset.mimeType, size: asset.fileSize, capturedAt: Date.now(),
      });
      setProof({ ...saved, profileId });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('proof.cameraOpenFailed'), 'error');
    } finally {
      setCapturing(false);
    }
  }, [id, profileId, t, toast]);

  /**
   * Index the captured photo AFTER the delivery is already recorded.
   *
   * Never throws: the delivery has happened and the driver is done. A failed
   * upload is surfaced as a warning and left for ops
   * (ops_deliveries_missing_proof) rather than being allowed to undo or block
   * anything the driver already completed.
   */
  const uploadProofBestEffort = useCallback(
    async (orderId: string) => {
      if (!proof || proof.profileId !== profileId || proof.orderId !== orderId) return;
      try {
        await recordProof(orderId, proof.uri, proof.capturedAt, proof.mime, proof.size, profileId);
        await removePendingProof(profileId, orderId, proof.capturedAt);
      } catch {
        toast(t('proof.uploadFailed'), 'error');
      }
    },
    [profileId, proof, t, toast],
  );

  const completeDelivery = useCallback(async () => {
    if (!id || !profileId || handoffWriting.current) return;
    handoffWriting.current = true;
    setBusy(true);
    try {
      const latest = await fetchJob(id, profileId);
      setJob(latest);
      if (!latest || latest.status !== 'out_for_delivery' || latest.handoffIssueId) return;
      if (isProofRequired(latest.dropoff_preference) && (proof?.orderId !== id || proof.profileId !== profileId)) return;
      if (latest.payment_method === 'cash_on_delivery' && !['paid', 'pending'].includes(latest.payment_status)) {
        toast(t(jobPaymentLabel(latest), { amount: latest.total_egp }), 'error');
        return;
      }
      if (jobPaymentLabel(latest) === 'job.collectCash') {
        const confirmed = await confirmDriverAction(t('job.confirmCashReceipt'),
          t('job.confirmCashReceiptBody', { amount: latest.total_egp }), t('common.cancel'), t('job.confirmCashReceipt'));
        if (!confirmed) return;
        await completeCodDelivery(id, latest.total_egp);
      } else {
        await advance(id, 'delivered');
      }
      await uploadProofBestEffort(id);
      await stopStreaming();
      router.replace('/home');
    } catch (error) {
      captureError(error, { where: 'driver.job.completeDelivery', orderId: id });
      toast(errorMessage('jobComplete', error), 'error');
      await load();
    } finally {
      handoffWriting.current = false;
      setBusy(false);
    }
  }, [errorMessage, id, load, profileId, proof, router, t, toast, uploadProofBestEffort]);

  // Recovery: the order is already delivered but the cash was never settled
  // (collectCod threw after the advance succeeded). Retry only the settlement —
  // no status change, so it is safe to repeat until the ledger is written.
  const settleCod = useCallback(async () => {
    if (!id || !profileId || handoffWriting.current) return;
    handoffWriting.current = true;
    setBusy(true);
    try {
      // Reconcile a lost response before ever asking about money again. The signed
      // read also verifies that this driver still owns this exact delivery.
      const latest = await fetchJob(id, profileId);
      if (!latest || jobPaymentLabel(latest) !== 'job.cashUnrecorded') return;
      const confirmed = await confirmDriverAction(t('job.confirmCashReceipt'),
        t('job.confirmCashReceiptBody', { amount: latest.total_egp }), t('common.cancel'),
        t('job.confirmCashReceipt'));
      if (!confirmed) return;
      await collectCod(id, latest.total_egp);
      await uploadProofBestEffort(id);
    } catch (error) {
      captureError(error, { where: 'driver.job.settleCod', orderId: id });
      toast(errorMessage('jobComplete', error), 'error');
    } finally {
      await load();
      handoffWriting.current = false;
      setBusy(false);
    }
  }, [errorMessage, id, load, profileId, t, toast, uploadProofBestEffort]);

  const navigateTo = useCallback(
    async (kind: 'restaurant' | 'dropoff') => {
      if (!job) return;
      const point =
        kind === 'restaurant'
          ? parseWkbPoint(job.restaurant_geo)
          : parseWkbPoint(job.dropoff_geo);
      const label =
        kind === 'restaurant'
          ? job.restaurant_name
          : addrLineForNav(job, {
              room: t('job.room'),
              building: t('job.building'),
              beach: t('job.beach'),
            });
      const ok = await openDirections({ point, label });
      if (!ok) toast(t('job.mapsError'), 'error');
    },
    [job, t, toast],
  );

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }
  if (loadError && !job) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xxl, backgroundColor: colors.bg }}>
        <Text style={{ color: colors.ink2, textAlign: 'center', writingDirection: direction.writingDirection }}>
          {loadError}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
          onPress={() => {
            setLoading(true);
            load();
          }}
          style={{ minHeight: 48, justifyContent: 'center', backgroundColor: colors.accent, borderRadius: radius.lg, paddingHorizontal: spacing.xl }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{t('common.retry')}</Text>
        </Pressable>
      </View>
    );
  }
  if (!job) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <Text testID="driver-job-assignment-ended" style={{ color: colors.ink2, textAlign: 'center', paddingHorizontal: spacing.xl }}>
          {t('job.assignmentChanged')}
        </Text>
        <Pressable onPress={() => router.replace('/home')} accessibilityRole="button" style={{ padding: spacing.lg }}>
          <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('nav.deliveries')}</Text>
        </Pressable>
      </View>
    );
  }

  const customerDialPhone = dialablePhone(job.customer_phone);
  const hasCurrentProof = proof?.orderId === job.id && proof.profileId === profileId;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ width: '100%', maxWidth: 680, alignSelf: 'center', paddingTop: spacing.lg, paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }}
      >
        <DeliveryOverview
          job={job}
          navigation={!loadError && !job.pickupOnHold && !job.handoffIssueId && !['delivered', 'cancelled', 'rejected'].includes(job.status) && (
            <View style={{ marginTop: spacing.xl, flexDirection: 'row', gap: spacing.md }}>
              {beforePickup(job.status) ? (
                <NavButton
                  icon="restaurant"
                  label={t('job.navigateRestaurant')}
                  onPress={() => navigateTo('restaurant')}
                />
              ) : (
                <NavButton
                  icon="navigate"
                  label={t('job.navigateCustomer')}
                  onPress={() => navigateTo('dropoff')}
                />
              )}
            </View>
          )}
          contact={!loadError && !['delivered', 'cancelled', 'rejected'].includes(job.status) && (
            <View style={{ marginTop: spacing.md, flexDirection: 'row', gap: spacing.md }}>
              {customerDialPhone && !beforePickup(job.status) && (
                <ContactButton
                  icon="phone"
                  label={t('job.callCustomer')}
                  onPress={() => {
                    Linking.openURL(`tel:${customerDialPhone}`).catch(() => {
                      toast(t('job.generalError'), 'error');
                    });
                  }}
                />
              )}
              <ContactButton
                icon="chat"
                label={t('job.message')}
                onPress={() => router.push(`/job/${id}/chat`)}
              />
            </View>
          )}
        />
        {profileId && <DriverHandoffPanel key={profileId + job.id} job={job} profileId={profileId} stale={Boolean(loadError)} refreshJob={refresh} />}
      </ScrollView>

      {/* Action bar */}
      <View style={{ padding: spacing.xl, paddingBottom: insets.bottom + spacing.md, borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }}>
        {loadError ? (
          <View style={{ gap: spacing.md }}>
            <Text accessibilityLiveRegion="polite" style={{ textAlign: direction.textAlign, color: colors.ink }}>
              {t('job.staleAssignment')}
            </Text>
            <DeliveryAction label={t('common.retry')} busy={false} onPress={() => void load()} />
          </View>
        ) : (
          <>
            {job.status === 'ready' && !job.pickupOnHold && !job.handoffIssueId && (
              <DeliveryAction label={t('job.pickedUpAction')} busy={busy} onPress={() => doAdvance('picked_up')} />
            )}
            {job.status === 'picked_up' && (
              <DeliveryAction label={t('job.startDelivery')} busy={busy} onPress={() => doAdvance('out_for_delivery')} />
            )}
            {job.status === 'out_for_delivery' && !job.handoffIssueId && (
              <View style={{ gap: spacing.md }}>
                {/* Handoff photo. Required only where nobody is at the door to
                    receive the order — for an in-person handoff the customer is the
                    witness, and demanding a photo of them would be worse than
                    useless. isProofRequired mirrors mig 194's SQL definition. */}
                <ProofRow
                  required={isProofRequired(job.dropoff_preference)}
                  captured={hasCurrentProof}
                  capturing={capturing}
                  onCapture={capturePhoto}
                  onRetake={capturePhoto}
                />
                <DeliveryAction
                  label={t('job.completeDelivery')}
                  busy={busy}
                  disabled={isProofRequired(job.dropoff_preference) && !hasCurrentProof}
                  onPress={completeDelivery}
                />
              </View>
            )}
            {job.handoffIssueId && <Text accessibilityLiveRegion="polite" style={{ textAlign: 'center', color: colors.ink2 }}>{t('job.handoffHold')}</Text>}
            {!job.handoffIssueId && (job.pickupOnHold || ['accepted', 'preparing'].includes(job.status)) && (
              <Text accessibilityLiveRegion="polite" style={{ textAlign: 'center', color: colors.ink2 }}>
                {t(job.pickupOnHold ? 'job.pickupHoldHint' : 'job.waitingRestaurant')}
              </Text>
            )}
            {job.status === 'delivered' &&
            job.payment_method === 'cash_on_delivery' &&
            job.payment_status === 'pending' ? (
              // Delivered but the cash settlement did not land (e.g. it failed
              // right after the status advanced). Offer a retry rather than a
              // terminal checkmark, so custody is never silently unledgered.
              <View style={{ gap: spacing.md }}>
                <Text style={{ textAlign: 'center', color: colors.ink2 }}>
                  {t('job.cashNotSettled')}
                </Text>
                <DeliveryAction
                  label={t('job.confirmCashReceipt')}
                  busy={busy}
                  onPress={settleCod}
                />
              </View>
            ) : (
              ['delivered', 'cancelled', 'rejected'].includes(job.status) && (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  {job.status === 'delivered' && <Icon name="check" size={18} color={colors.green} />}
                  <Text style={{ textAlign: 'center', color: colors.greenText, fontWeight: '700' }}>
                    {t(deliveryStatusKey(job.status))}
                  </Text>
                </View>
              )
            )}
          </>
        )}
      </View>
    </View>
  );
}

/**
 * Handoff-photo control.
 *
 * When a photo is REQUIRED the copy says why, because a driver who does not know
 * why the Complete button is dim will read it as a broken app and call dispatch.
 * When it is optional the control is still offered — a driver who senses a
 * dispute coming should be able to protect themselves.
 */
function ProofRow({
  required,
  captured,
  capturing,
  onCapture,
  onRetake,
}: {
  required: boolean;
  captured: boolean;
  capturing: boolean;
  onCapture: () => void;
  onRetake: () => void;
}) {
  const colors = useThemeColors();
  const { t } = useI18n();

  if (captured) {
    return (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          backgroundColor: colors.greenSoft,
          borderRadius: radius.lg,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
        }}
      >
        <Icon name="check" size={18} color={colors.greenText} />
        <Text style={{ flex: 1, color: colors.greenText, fontWeight: '700', fontSize: font.sizes.base }}>
          {t('proof.ready')}
        </Text>
        <Pressable
          onPress={onRetake}
          accessibilityRole="button"
          accessibilityLabel={t('proof.retakeA11y')}
          hitSlop={8}
          style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm }}
        >
          <Text style={{ color: colors.accentText, fontWeight: '700', fontSize: font.sizes.sm }}>
            {t('proof.retake')}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <Pressable
      onPress={onCapture}
      disabled={capturing}
      accessibilityRole="button"
      accessibilityLabel={required ? t('proof.takeRequiredA11y') : t('proof.takeOptionalA11y')}
      accessibilityState={{ busy: capturing, disabled: capturing }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        minHeight: 52,
        borderWidth: required ? 2 : 1,
        borderColor: required ? colors.amber : colors.line,
        backgroundColor: required ? colors.amberSoft : colors.surface,
        borderRadius: radius.lg,
        paddingHorizontal: spacing.lg,
        opacity: capturing ? 0.6 : 1,
      }}
    >
      {capturing ? (
        <ActivityIndicator color={required ? colors.amberText : colors.accentText} />
      ) : (
        <Icon name="camera" size={18} color={required ? colors.amberText : colors.accentText} />
      )}
      <View style={{ flex: 1 }}>
        <Text
          style={{
            color: required ? colors.amberText : colors.ink,
            fontWeight: '700',
            fontSize: font.sizes.base,
          }}
        >
          {required ? t('proof.required') : t('proof.optional')}
        </Text>
        <Text style={{ color: colors.ink2, fontSize: font.sizes.xs }}>
          {required
            ? t('proof.requiredHint')
            : t('proof.optionalHint')}
        </Text>
      </View>
    </Pressable>
  );
}

function NavButton({
  icon,
  label,
  onPress,
}: {
  icon: 'restaurant' | 'navigate';
  label: string;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.sm,
        backgroundColor: colors.accentSoft,
        borderRadius: radius.lg,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.lg,
      }}
    >
      <Icon name={icon} size={18} color={colors.accentDark} />
      <Text style={{ flexShrink: 1, textAlign: 'center', color: colors.accentDark, fontWeight: '700', fontSize: font.sizes.base }}>{label}</Text>
    </Pressable>
  );
}

function ContactButton({
  icon,
  label,
  onPress,
}: {
  icon: 'phone' | 'chat';
  label: string;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.sm,
        backgroundColor: colors.accentSoft,
        borderWidth: 1,
        borderColor: colors.accent,
        borderRadius: radius.lg,
        minHeight: 48,
        paddingVertical: spacing.md,
      }}
    >
      <Icon name={icon} size={18} color={colors.accentDark} />
      <Text style={{ color: colors.accentDark, fontWeight: '700', fontSize: font.sizes.base }}>{label}</Text>
    </Pressable>
  );
}

/** Compact one-line address for a maps free-text fallback (no exact pin). */
function addrLineForNav(
  job: Job,
  copy: { room: string; building: string; beach: string },
): string {
  const a = job.address_snapshot;
  if (a?.kind === 'hotel') return [a.hotelName, a.roomNumber && `${copy.room} ${a.roomNumber}`].filter(Boolean).join(' ');
  if (a?.kind === 'street') return [a.streetText, a.building && `${copy.building} ${a.building}`].filter(Boolean).join(', ');
  if (a?.kind === 'beach_pin') return a.beachName ?? copy.beach;
  return a?.label ?? job.restaurant_name;
}
