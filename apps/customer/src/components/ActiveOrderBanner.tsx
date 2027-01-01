import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOrderUpdates } from '../hooks/useOrderUpdates';
import { meetingPointKey } from '../lib/orderAttention';
import { useT } from '../i18n';
import { trackingCopy } from '../lib/trackingCopy';
import { useDirection } from '../lib/direction';
import { deliveryClock } from '../lib/orderExperience';
import { confirmedDeliveryTime } from '../lib/openHours';
import { useSession } from '../store/session';
import { font, radius, shadow } from '../theme';
import { makeStyles } from '../themeProvider';
import { PressableScale } from './PressableScale';
import { Icon } from './Icon';
import { orderStatusIcon } from '../lib/orderStatusIcon';

const TAB_BAR_GAP = 10;

// Keep one quiet tracker visible, prioritizing orders that need a response.
export function ActiveOrderBanner({ inline = false, menuHeight = 62, onHeightChange }: {
  inline?: boolean; menuHeight?: number; onHeightChange?: (height: number) => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const insets = useSafeAreaInsets();
  const { updates } = useOrderUpdates('banner');
  const current = updates[0];
  const order = current?.order;
  const reply = current?.reply;
  const [now, setNow] = useState(Date.now);

  // Refresh on the next minute boundary, including the moment the ETA expires.
  useEffect(() => {
    if (!order) return;
    const remaining = (order.scheduledFor ?? order.etaAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), (remaining % 60_000 || 60_000) + 20);
    return () => clearTimeout(timer);
  }, [order?.id, order?.etaAt, order?.scheduledFor, now]);

  useEffect(() => {
    if (!order) onHeightChange?.(0);
  }, [!!order, onHeightChange]);

  if (!order) return null;

  const clock = deliveryClock(order, Math.max(now, Date.now()));
  const etaText = clock.overdue ? t('order.overdue') : order.scheduledFor
    ? confirmedDeliveryTime(order.scheduledFor, locale)
    : t('banner.etaMin', { n: clock.minutes });

  const orderT = trackingCopy(t, order.verticalId, order.restaurantId);
  const status = orderT(`status.${order.status}`);
  const meeting = order.status === 'out_for_delivery' ? meetingPointKey(order.addressSnapshot) : null;
  const headline = reply ? orderT(reply.kind === 'kitchen' ? 'inbox.kitchenReply' : 'inbox.driverReply')
    : !Number.isFinite(order.scheduledFor ?? order.etaAt) ? status
    : clock.overdue ? `${etaText} · ${status}` : `${status} · ${etaText}`;
  const detail = meeting ? `${t(meeting)} · ${order.restaurantName}` : order.restaurantName;
  return (
    <PressableScale
      onLayout={event => onHeightChange?.(event.nativeEvent.layout.height)}
      haptic="tap"
      onPress={() => {
        router.push(`/order/${order.id}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${headline} · ${detail}`}
      style={[
        styles.wrap,
        dir.row,
        inline ? styles.inline : { bottom: Math.max(insets.bottom, 14) + menuHeight + TAB_BAR_GAP },
      ]}>
      <Icon name={reply ? 'bell' : orderStatusIcon[order.status]} size={34} appearance="artwork" />
      <View style={{ flex: 1 }}>
        <Text accessibilityLiveRegion="polite" style={[styles.status, dir.text]} numberOfLines={2}>
          {headline}
        </Text>
        <Text style={[styles.restaurant, dir.text]} numberOfLines={1}>
          {detail}
        </Text>
      </View>
      <View style={[styles.trackBtn, dir.row]}>
        <Icon name={reply ? 'chat' : 'deliveryRoute'} size={18} color={styles.trackText.color} appearance="symbol" />
        <Text style={styles.trackText}>{t(reply ? 'inbox.review' : 'banner.track')}</Text>
      </View>
    </PressableScale>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.xl,
    backgroundColor: colors.ink,
    alignItems: 'center',
    gap: 10,
    ...shadow.card,
  },
  inline: { position: 'relative', left: 0, right: 0, marginHorizontal: 16, marginTop: 8 },
  status: { color: colors.onInk, fontSize: font.sizes.md, fontWeight: font.weights.bold },
  restaurant: { color: colors.onInkMuted, fontSize: font.sizes.sm, marginTop: 1 },
  trackBtn: {
    backgroundColor: colors.accent,
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  trackText: { color: colors.onAccent, fontSize: font.sizes.sm, fontWeight: font.weights.bold },
}));
