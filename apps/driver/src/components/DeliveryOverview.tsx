import { EditorialTitle } from './CoastalType';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { Job } from '../jobs';
import { jobPaymentLabel } from '../jobPayment';
import { deliveryStatusKey } from '../i18n';
import { useI18n } from '../i18n-context';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { DeliveryCountdown } from './DeliveryCountdown';
import { DropoffPreferenceCard } from './DropoffPreferenceCard';
import { HotelHandoffCard } from './HotelHandoffCard';
import { Icon } from './Icon';

type Props = { job: Job; navigation?: ReactNode; contact?: ReactNode };

export function DeliveryOverview({ job, navigation, contact }: Props) {
  const colors = useThemeColors();
  const { direction, locale, t } = useI18n();
  const bagCount = job.items.reduce((count, item) => count + (item.quantity ?? 1), 0);
  const payment = jobPaymentLabel(job);
  const paymentSettled = payment === 'job.cashRecorded' || payment === 'job.paidCard';
  const addr = job.address_snapshot;
  const addrLine =
    addr?.kind === 'hotel'
      ? `${addr.hotelName ?? t('job.hotel')} · ${t('job.room')} ${addr.roomNumber ?? '—'}${addr.handoff ? ` · ${addr.handoff}` : ''}`
      : addr?.kind === 'street'
        ? `${addr.streetText ?? ''}${addr.building ? `, ${t('job.building')} ${addr.building}` : ''}${addr.apartment ? `, ${t('job.apartment')} ${addr.apartment}` : ''}`
        : addr?.kind === 'beach_pin'
          ? `${t('job.beachPin')} · ${addr.beachName ?? ''}`
          : (addr?.label ?? t('job.address'));
  return (
    <>
      <View style={{ backgroundColor: colors.harbor, padding: spacing.xl, borderRadius: radius.xxl, gap: spacing.sm }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Icon name="compass" color={colors.harborMuted} size={18} />
            <Text style={{ color: colors.harborMuted, fontSize: font.sizes.base, fontWeight: '700' }}>{t(job.handoffIssueId ? 'job.handoffPaused' : job.pickupOnHold ? 'job.pickupHold' : deliveryStatusKey(job.status))}</Text>
          </View>
          <Text selectable accessibilityLabel={t('job.codeA11y', { code: job.short_code })} style={{ color: colors.harborMuted, fontWeight: '600', writingDirection: 'ltr', fontVariant: ['tabular-nums'] }}>{job.short_code}</Text>
        </View>
        <EditorialTitle accessibilityRole="header" style={{ color: colors.onHarbor, fontSize: 34, fontWeight: '800', textAlign: direction.textAlign }}>
          {job.restaurant_name}
        </EditorialTitle>
        {!job.handoffIssueId && !job.pickupOnHold && !['delivered', 'cancelled', 'rejected'].includes(job.status) && (
          <DeliveryCountdown etaAt={job.eta_at} beforePickup={beforePickup(job.status)} />
        )}
      </View>

      {navigation}

      {/* Status timeline */}
      <View style={{ marginTop: spacing.lg, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {(['ready', 'picked_up', 'out_for_delivery', 'delivered'] as const).map((s) => {
          const order = ['ready', 'picked_up', 'out_for_delivery', 'delivered'];
          const done = order.indexOf(job.status) >= order.indexOf(s);
          const label = t(deliveryStatusKey(s));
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
        showCashChange={payment === 'job.collectCash'}
      />

      {contact}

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
      {bagCount > 0 && (
        <View style={{ marginTop: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, padding: spacing.lg }}>
          <Text testID="driver-bag-count" accessibilityRole="header" style={{ fontSize: font.sizes.xs, color: colors.ink3, fontWeight: '700', textTransform: 'uppercase' }}>
            {t(bagCount === 1 ? 'job.bagOne' : 'job.bagMany', {
              count: bagCount.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en'),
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
                  {it.choices?.map((choice, index) => (
                    <Text key={index} style={{ color: colors.ink2, fontSize: font.sizes.sm, textAlign: direction.textAlign }}>{choice}</Text>
                  ))}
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
      <View testID="driver-job-payment" style={{ marginTop: spacing.md, backgroundColor: paymentSettled ? colors.greenSoft : colors.amberSoft, borderRadius: radius.xl, padding: spacing.lg }}>
        <Text style={{ fontWeight: '700', fontSize: font.sizes.lg, textAlign: direction.textAlign, color: paymentSettled ? colors.greenText : colors.amberText }}>
          {t(payment, { amount: job.total_egp })}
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
    </>
  );
}

/** True while the order is still at/awaiting the restaurant (pre-pickup). */
export function beforePickup(status: Job['status']): boolean {
  return ['accepted', 'preparing', 'ready'].includes(status);
}
