import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { advance, collectCod, completeCodDelivery, fetchJob, subscribeJob, type Job } from '../../src/jobs';
import { isProofRequired, recordProof } from '../../src/proofOfDelivery';
import { startStreaming, stopStreaming } from '../../src/location';
import { parseWkbPoint } from '../../src/geo';
import { openDirections } from '../../src/navigation';
import { dialablePhone } from '../../src/dialablePhone';
import { font, radius, spacing } from '../../src/theme';
import { useThemeColors } from '../../src/themeProvider';
import { Icon } from '../../src/components/Icon';
import { HotelHandoffCard } from '../../src/components/HotelHandoffCard';
import { DropoffPreferenceCard } from '../../src/components/DropoffPreferenceCard';
import { DeliveryCountdown } from '../../src/components/DeliveryCountdown';
import { useToast } from '../../src/components/Toast';
import { useI18n } from '../../src/i18n-context';
import type { TranslationKey } from '../../src/i18n';
import { captureError } from '../../src/lib/crash';

export default function JobScreen() {
  const colors = useThemeColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { direction, errorMessage, t } = useI18n();
  const [job, setJob] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Handoff photo, held locally until the delivery is confirmed. Capture is
  // instant and offline; the UPLOAD deliberately happens after the status
  // advance, so a weak signal can never strand a completed delivery.
  const [proof, setProof] = useState<{ uri: string; mime?: string | null; size?: number | null } | null>(
    null,
  );
  const [capturing, setCapturing] = useState(false);
  const trackingErrorShown = useRef(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const j = await fetchJob(id);
      setJob(j);
      setLoadError(null);
    } catch (error) {
      captureError(error, {
        where: 'driver.job.load',
        orderId: id,
      });
      const message = errorMessage('jobUpdate', error);
      setLoadError(message);
      toast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [errorMessage, id, toast]);

  useEffect(() => {
    load();
  }, [load]);

  // Live job updates: without this the screen fetched once and went stale, so a
  // kitchen marking the order ready — or a dispatcher reassigning/cancelling —
  // stayed invisible until the driver left and re-entered. Mirrors the customer
  // order subscription; refetches on any orders UPDATE and on reconnect.
  useEffect(() => {
    if (!id) return;
    const unsubscribe = subscribeJob(id, (j) => {
      setJob(j);
      setLoadError(null);
      setLoading(false);
    });
    return unsubscribe;
  }, [id]);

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
      if (!id) return;
      setBusy(true);
      try {
        // Give the driver a prominent disclosure immediately before Android/iOS
        // asks for background access. Do not advance to picked_up if tracking
        // cannot start: the customer and dispatch would otherwise see stale GPS.
        if (next === 'picked_up') {
          const accepted = await confirmBackgroundTracking(
            t('tracking.title'),
            t('tracking.body'),
            t('tracking.notNow'),
            t('common.continue'),
          );
          if (!accepted) return;
          try {
            await startStreaming(id);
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
      } finally {
        setBusy(false);
      }
    },
    [errorMessage, id, load, t],
  );

  const capturePhoto = useCallback(async () => {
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
      setProof({ uri: asset.uri, mime: asset.mimeType, size: asset.fileSize });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('proof.cameraOpenFailed'), 'error');
    } finally {
      setCapturing(false);
    }
  }, [toast]);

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
      if (!proof) return;
      try {
        await recordProof(orderId, proof.uri, Date.now(), proof.mime, proof.size);
      } catch {
        toast(t('proof.uploadFailed'), 'error');
      }
    },
    [proof, toast],
  );

  const completeDelivery = useCallback(async () => {
    if (!id || !job) return;
    // COD: confirm cash collected before marking delivered.
    if (job.payment_method === 'cash_on_delivery' && job.payment_status !== 'paid') {
      Alert.alert(
        t('job.collectCashTitle'),
        t('job.collectCashBody', { amount: job.total_egp }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('job.cashCollected', { amount: job.total_egp }),
            onPress: async () => {
              setBusy(true);
              try {
                // Deliver first, then settle the cash — mark_cod_collected
                // (mig 202 F-06) rejects collection on a non-delivered order.
                // If collectCod throws after the advance, the order is correctly
                // delivered and the row below offers a retry rather than
                // stranding it.
                await completeCodDelivery(id, job.total_egp);
                // After the advance, on purpose: the photo must never gate the
                // status change (see src/proofOfDelivery.ts).
                await uploadProofBestEffort(id);
                await stopStreaming();
                router.replace('/home');
              } catch (e) {
                captureError(e, {
                  where: 'driver.job.completeCod',
                  orderId: id,
                });
                toast(errorMessage('jobComplete', e), 'error');
              } finally {
                setBusy(false);
              }
            },
          },
        ],
      );
      return;
    }
    // Card (already paid): just deliver.
    setBusy(true);
    try {
      await advance(id, 'delivered');
      await uploadProofBestEffort(id);
      await stopStreaming();
      router.replace('/home');
    } catch (e) {
      captureError(e, {
        where: 'driver.job.completeCard',
        orderId: id,
      });
      toast(errorMessage('jobComplete', e), 'error');
    } finally {
      setBusy(false);
    }
  }, [errorMessage, id, job, router, t, toast, uploadProofBestEffort]);

  // Recovery: the order is already delivered but the cash was never settled
  // (collectCod threw after the advance succeeded). Retry only the settlement —
  // no status change, so it is safe to repeat until the ledger is written.
  const settleCod = useCallback(async () => {
    if (!id || !job) return;
    Alert.alert(
      t('job.collectCashTitle'),
      t('job.collectCashBody', { amount: job.total_egp }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('job.cashCollected', { amount: job.total_egp }),
          onPress: async () => {
            setBusy(true);
            try {
              await collectCod(id, job.total_egp);
              await load();
            } catch (e) {
              captureError(e, { where: 'driver.job.settleCod', orderId: id });
              toast(errorMessage('jobComplete', e), 'error');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  }, [errorMessage, id, job, load, t, toast]);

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
        <Text style={{ color: colors.ink2 }}>{t('job.notFound')}</Text>
      </View>
    );
  }

  const addr = job.address_snapshot;
  const addrLine =
    addr?.kind === 'hotel'
      ? `${addr.hotelName ?? t('job.hotel')} · ${t('job.room')} ${addr.roomNumber ?? '—'}${addr.handoff ? ` · ${addr.handoff}` : ''}`
      : addr?.kind === 'street'
        ? `${addr.streetText ?? ''}${addr.building ? `, ${t('job.building')} ${addr.building}` : ''}${addr.apartment ? `, ${t('job.apartment')} ${addr.apartment}` : ''}`
        : addr?.kind === 'beach_pin'
          ? `${t('job.beachPin')} · ${addr.beachName ?? ''}`
          : (addr?.label ?? t('job.address'));
  const customerDialPhone = dialablePhone(job.customer_phone);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ width: '100%', maxWidth: 680, alignSelf: 'center', paddingTop: spacing.lg, paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }}
      >
        <View style={{ backgroundColor: colors.harbor, padding: spacing.xl, borderRadius: radius.xxl, gap: spacing.sm }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Icon name="compass" color={colors.harborMuted} size={18} />
              <Text style={{ color: colors.harborMuted, fontSize: font.sizes.base, fontWeight: '700' }}>{t(statusKey(job.status))}</Text>
            </View>
            <Text selectable accessibilityLabel={t('job.codeA11y', { code: job.short_code })} style={{ color: colors.harborMuted, fontWeight: '600', writingDirection: 'ltr', fontVariant: ['tabular-nums'] }}>{job.short_code}</Text>
          </View>
          <Text accessibilityRole="header" style={{ color: colors.onHarbor, fontSize: font.sizes.xxxl, fontWeight: '800', textAlign: direction.textAlign }}>
            {job.restaurant_name}
          </Text>
          {!['delivered', 'cancelled', 'rejected'].includes(job.status) && (
            <DeliveryCountdown etaAt={job.eta_at} beforePickup={beforePickup(job.status)} />
          )}
        </View>

        {/* Navigate — destination depends on whether we've picked up yet.
            Before pickup: head to the restaurant. After: head to the customer. */}
        {!['delivered', 'cancelled', 'rejected'].includes(job.status) && (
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

        {/* Status timeline */}
        <View style={{ marginTop: spacing.lg, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {(['ready', 'picked_up', 'out_for_delivery', 'delivered'] as const).map((s) => {
            const order = ['ready', 'picked_up', 'out_for_delivery', 'delivered'];
            const done = order.indexOf(job.status) >= order.indexOf(s);
            const label = t(stepKey(s));
            return (
              <View key={s} style={{ flexBasis: '45%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <View
                  accessible
                  accessibilityLabel={t('job.stepA11y', {
                    step: label,
                    state: done ? t('common.complete') : t('common.notComplete'),
                  })}
                  style={{
                    width: 16, height: 16, borderRadius: 8,
                    alignItems: 'center', justifyContent: 'center',
                    backgroundColor: done ? colors.accent : colors.line,
                  }}
                >
                  {done && <Icon name="check" size={11} color={colors.onAccent} />}
                </View>
                <Text style={{ flex: 1, color: done ? colors.ink : colors.ink3, fontWeight: done ? '600' : '400', fontSize: font.sizes.base, textAlign: direction.textAlign }}>
                  {label}
                </Text>
              </View>
            );
          })}
        </View>

        {/* Drop-off. Hotel deliveries get a dedicated handoff card (room number
            big, plain-language handoff) so the order lands with no phone call —
            the core Sharm tourist promise. Street/beach keep the compact line. */}
        {addr?.kind === 'hotel' ? (
          <HotelHandoffCard
            hotelName={addr.hotelName}
            roomNumber={addr.roomNumber}
            handoff={addr.handoff}
            landmark={addr.landmark}
          />
        ) : (
          <View style={{ marginTop: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, padding: spacing.lg }}>
            <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, fontWeight: '700', textTransform: 'uppercase' }}>
              {t('job.deliverTo')}
            </Text>
            <Text style={{ fontSize: font.sizes.lg, color: colors.ink, marginTop: 4, textAlign: direction.textAlign }}>{addrLine}</Text>
            {addr?.landmark ? (
              <Text style={{ color: colors.ink2, fontSize: font.sizes.sm, marginTop: 2, textAlign: direction.textAlign }}>{t('job.landmark', { landmark: addr.landmark })}</Text>
            ) : null}
          </View>
        )}

        <DropoffPreferenceCard
          preference={job.dropoff_preference}
          note={job.dropoff_note}
          collectibleEgp={job.total_egp}
        />

        {/* Contact the customer. In-app chat is always available once assigned;
            the phone call is offered from pickup onward (picked_up +
            out_for_delivery) — a driver heading over often needs to call about a
            gate code or hotel wing, not just at the door. Kept off pre-pickup for
            privacy (the driver shouldn't hold the customer's number while the
            order is still at the restaurant); customer_phone is also only surfaced
            for an accepted, non-terminal job, so the presence check below is the
            natural backstop. mig 028 fetches customer_phone but it was long
            unsurfaced — the #1 buried feature. */}
        {!['delivered', 'cancelled', 'rejected'].includes(job.status) && (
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

        {/* Customer's delivery note (kitchen_notes) — fetched but never shown
            before. Only render when the customer actually left one. */}
        {job.kitchen_notes?.trim() ? (
          <View style={{ marginTop: spacing.md, backgroundColor: colors.amberSoft, borderRadius: radius.xl, padding: spacing.lg }}>
            <Text style={{ fontSize: font.sizes.xs, color: colors.amberText, fontWeight: '700', textTransform: 'uppercase' }}>
              {t('job.customerNote')}
            </Text>
            <Text style={{ fontSize: font.sizes.base, color: colors.ink, marginTop: 4 }}>
              {job.kitchen_notes.trim()}
            </Text>
          </View>
        ) : null}

        {/* Order items — so the driver can verify the bag before leaving the restaurant. */}
        {job.items.length > 0 && (
          <View style={{ marginTop: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, padding: spacing.lg }}>
            <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, fontWeight: '700', textTransform: 'uppercase' }}>
              {t(job.items.length === 1 ? 'job.bagOne' : 'job.bagMany', {
                count: job.items.length,
              })}
            </Text>
            <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
              {job.items.map((it, i) => (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
                  <Text style={{ color: colors.accentText, fontWeight: '800', fontSize: font.sizes.base, minWidth: 22 }}>
                    {it.quantity ?? 1}×
                  </Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.ink, fontSize: font.sizes.base }}>{it.name}</Text>
                    {it.notes ? (
                      <Text style={{ color: colors.ink3, fontSize: font.sizes.sm }}>{it.notes}</Text>
                    ) : null}
                    {/* The driver is the last person between the pharmacy and
                        the customer, so this is where the requirement can still
                        be acted on. Deliberately states the ACTION ("check the
                        prescription"), not just the property — a driver
                        scanning a bag list needs to know what to DO. */}
                    {it.requiresPrescription ? (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          marginTop: 4,
                          alignSelf: 'flex-start',
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: radius.md,
                          backgroundColor: colors.redSoft,
                          borderWidth: 1,
                          borderColor: colors.red,
                        }}
                        accessibilityRole="text"
                        accessibilityLabel={t('job.prescriptionA11y')}>
                        <Text
                          style={{
                            // redText, not red: the theme documents redText as
                            // 5.53:1 on redSoft where plain red is only 4.04:1.
                            // A safety warning has to clear AA.
                            color: colors.redText,
                            fontSize: font.sizes.sm,
                            fontWeight: '800',
                          }}>
                          {t('job.prescription')}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* Payment */}
        <View style={{ marginTop: spacing.md, backgroundColor: job.payment_method === 'cash_on_delivery' ? colors.amberSoft : colors.greenSoft, borderRadius: radius.xl, padding: spacing.lg }}>
          <Text style={{ fontWeight: '700', fontSize: font.sizes.lg, textAlign: direction.textAlign, color: job.payment_method === 'cash_on_delivery' ? colors.amberText : colors.greenText }}>
            {job.payment_method === 'cash_on_delivery'
              ? t('job.collectCash', { amount: job.total_egp })
              : t('job.paidCard', { amount: job.total_egp })}
          </Text>
          {/* Tip (tip_egp) — fetched but never displayed, so the driver couldn't
              see the tip they earned on this delivery. */}
          {job.tip_egp > 0 && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
              <Icon name="star" size={13} color={colors.star} />
              <Text style={{ color: colors.ink2, fontSize: font.sizes.sm, fontWeight: '600' }}>
                {t('job.tipIncluded', { amount: job.tip_egp })}
              </Text>
            </View>
          )}
        </View>
      </ScrollView>

      {/* Action bar */}
      <View style={{ padding: spacing.xl, paddingBottom: insets.bottom + spacing.md, borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }}>
        {job.status === 'ready' && (
          <Action label={t('job.pickedUpAction')} busy={busy} onPress={() => doAdvance('picked_up')} />
        )}
        {job.status === 'picked_up' && (
          <Action label={t('job.startDelivery')} busy={busy} onPress={() => doAdvance('out_for_delivery')} />
        )}
        {job.status === 'out_for_delivery' && (
          <View style={{ gap: spacing.md }}>
            {/* Handoff photo. Required only where nobody is at the door to
                receive the order — for an in-person handoff the customer is the
                witness, and demanding a photo of them would be worse than
                useless. isProofRequired mirrors mig 194's SQL definition. */}
            <ProofRow
              required={isProofRequired(job.dropoff_preference)}
              captured={proof !== null}
              capturing={capturing}
              onCapture={capturePhoto}
              onRetake={capturePhoto}
            />
            <Action
              label={t('job.completeDelivery')}
              busy={busy}
              disabled={isProofRequired(job.dropoff_preference) && proof === null}
              onPress={completeDelivery}
            />
          </View>
        )}
        {['accepted', 'preparing'].includes(job.status) && (
          <Text style={{ textAlign: 'center', color: colors.ink2 }}>
            {t('job.waitingRestaurant')}
          </Text>
        )}
        {job.status === 'delivered' &&
        job.payment_method === 'cash_on_delivery' &&
        job.payment_status !== 'paid' ? (
          // Delivered but the cash settlement did not land (e.g. it failed
          // right after the status advanced). Offer a retry rather than a
          // terminal checkmark, so custody is never silently unledgered.
          <View style={{ gap: spacing.md }}>
            <Text style={{ textAlign: 'center', color: colors.ink2 }}>
              {t('job.cashNotSettled')}
            </Text>
            <Action
              label={t('job.cashCollected', { amount: job.total_egp })}
              busy={busy}
              onPress={settleCod}
            />
          </View>
        ) : (
          ['delivered', 'cancelled', 'rejected'].includes(job.status) && (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              {job.status === 'delivered' && <Icon name="check" size={18} color={colors.green} />}
              <Text style={{ textAlign: 'center', color: colors.greenText, fontWeight: '700' }}>
                {t(statusKey(job.status))}
              </Text>
            </View>
          )
        )}
      </View>
    </View>
  );
}

function confirmBackgroundTracking(
  title: string,
  body: string,
  cancel: string,
  proceed: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      body,
      [
        { text: cancel, style: 'cancel', onPress: () => resolve(false) },
        { text: proceed, onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

function Action({
  label,
  busy,
  disabled = false,
  onPress,
}: {
  label: string;
  busy: boolean;
  /** Not allowed YET (e.g. a required photo is missing) — distinct from `busy`. */
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  const blocked = busy || disabled;
  return (
    <Pressable
      onPress={onPress}
      disabled={blocked}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: blocked, busy }}
      style={{ backgroundColor: colors.accent, borderRadius: radius.lg, paddingVertical: spacing.lg, alignItems: 'center', opacity: blocked ? 0.6 : 1 }}
    >
      {busy ? <ActivityIndicator color={colors.onAccent} /> : <Text style={{ color: colors.onAccent, fontSize: font.sizes.lg, fontWeight: '700' }}>{label}</Text>}
    </Pressable>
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

/** True while the order is still at/awaiting the restaurant (pre-pickup). */
function beforePickup(status: Job['status']): boolean {
  return ['accepted', 'preparing', 'ready'].includes(status);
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

function stepKey(
  s: 'ready' | 'picked_up' | 'out_for_delivery' | 'delivered',
): TranslationKey {
  return {
    ready: 'job.status.ready',
    picked_up: 'job.status.pickedUp',
    out_for_delivery: 'job.status.outForDelivery',
    delivered: 'job.status.delivered',
  }[s] as TranslationKey;
}

function statusKey(status: Job['status']): TranslationKey {
  return {
    placed: 'job.status.placed',
    accepted: 'job.status.accepted',
    preparing: 'job.status.preparing',
    ready: 'job.status.ready',
    picked_up: 'job.status.pickedUp',
    out_for_delivery: 'job.status.outForDelivery',
    delivered: 'job.status.delivered',
    cancelled: 'job.status.cancelled',
    rejected: 'job.status.rejected',
  }[status] as TranslationKey;
}
