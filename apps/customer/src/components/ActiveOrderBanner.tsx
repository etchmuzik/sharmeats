import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { db } from '../data';
import type { Order } from '../data/types';
import { useT } from '../i18n';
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

const TERMINAL: Order['status'][] = ['delivered', 'cancelled', 'rejected'];

/**
 * Persistent "order in flight" pill shown above the tab bar (Talabat-style).
 * Mounted only inside the tabs layout, so the dedicated tracking screen never
 * shows a duplicate. Best-effort: any load error simply hides the banner.
 */
export function ActiveOrderBanner({ inline = false, menuHeight = 62, onHeightChange }: {
  inline?: boolean; menuHeight?: number; onHeightChange?: (height: number) => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const pathname = usePathname();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const insets = useSafeAreaInsets();
  const [order, setOrder] = useState<Order | null>(null);
  const [now, setNow] = useState(Date.now());

  const request = useRef(0);
  const load = useCallback(async () => {
    const token = ++request.current;
    try {
      const active = await db.orders.listActive();
      if (request.current === token) setOrder(active[0] ?? null);
    } catch {
      // Banner is decorative — never surface errors here.
    }
  }, []);

  // Reload on mount, on every tab change (cheap single query — catches orders
  // placed moments ago), and when the app returns to the foreground (Realtime
  // sockets drop in background).
  useEffect(() => {
    load();
  }, [load, pathname]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') { setNow(Date.now()); load(); }
    });
    return () => sub.remove();
  }, [load]);

  // Live status for the order we're showing; when it terminates, look for the
  // next active order (or hide).
  useEffect(() => {
    if (!order?.id) return;
    const unsub = db.orders.subscribe(
      order.id,
      (o) => {
        if (TERMINAL.includes(o.status)) { setOrder(null); load(); }
        else { request.current++; setOrder(o); }
      },
      'banner',
    );
    return unsub;
  }, [order?.id, load]);

  // Refresh on the next minute boundary, including the moment the ETA expires.
  useEffect(() => {
    if (!order) return;
    const remaining = (order.scheduledFor ?? order.etaAt) - Date.now();
    if (remaining <= 0) return;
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

  const status = t(`status.${order.status}`);
  const headline = clock.overdue ? `${etaText} · ${status}` : `${status} · ${etaText}`;
  return (
    <PressableScale
      onLayout={event => onHeightChange?.(event.nativeEvent.layout.height)}
      haptic="tap"
      onPress={() => {
        router.push(`/order/${order.id}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${headline} · ${order.restaurantName}`}
      style={[
        styles.wrap,
        dir.row,
        inline ? styles.inline : { bottom: Math.max(insets.bottom, 14) + menuHeight + TAB_BAR_GAP },
      ]}>
      <Icon name={orderStatusIcon[order.status]} size={34} appearance="artwork" />
      <View style={{ flex: 1 }}>
        <Text style={[styles.status, dir.text]} numberOfLines={1}>
          {headline}
        </Text>
        <Text style={[styles.restaurant, dir.text]} numberOfLines={1}>
          {order.restaurantName}
        </Text>
      </View>
      <View style={[styles.trackBtn, dir.row]}>
        <Icon name="deliveryRoute" size={18} color={styles.trackText.color} appearance="symbol" />
        <Text style={styles.trackText}>{t('banner.track')}</Text>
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
