import type { Order } from '../data/types';
import type { Locale } from '../store/session';
import { cairoTime, confirmedDeliveryTime } from './openHours';
import { trackingCopy } from './trackingCopy';

type Delivery = Pick<Order, 'status' | 'etaAt' | 'scheduledFor'> & Partial<Pick<Order, 'verticalId'>>;
type Translate = (key: string, params?: Record<string, string | number>) => string;

// Only these presentation fields cross into the lock screen. Never spread an
// order into the activity, even for development builds.
export type LiveDeliveryProps = {
  stage: string;
  timing: string;
  compactTime: string | null;
  refresh: string;
  moving: boolean;
  rtl: boolean;
};

// Dynamic Island's trailing slot fits a clock, not a translated ETA sentence.
// Use the venue time zone even when the traveller's device is set to home time.
function compactCairoTime(at: number, locale: Locale) {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG-u-nu-arab' : locale, {
    timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(at);
}

export function liveDelivery(order: Delivery, locale: Locale, t: Translate, now: number) {
  if (!['placed', 'accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery'].includes(order.status)) return null;
  const arrival = order.scheduledFor ?? order.etaAt;
  if (!Number.isFinite(arrival) || !Number.isFinite(new Date(arrival).getTime())) return null;
  const late = arrival <= now;
  const props: LiveDeliveryProps = {
    stage: trackingCopy(t, order.verticalId)(`status.${order.status}`),
    timing: late ? t('order.overdue') : t('journey.eta', {
      time: order.scheduledFor ? confirmedDeliveryTime(arrival, locale) : cairoTime(arrival, locale),
    }),
    compactTime: late ? null : compactCairoTime(arrival, locale),
    refresh: t('journey.refresh'),
    moving: order.status === 'picked_up' || order.status === 'out_for_delivery',
    rtl: locale === 'ar',
  };
  // No remote pushes. When suspended, let ActivityKit hide the old estimate
  // at the promised time or after three minutes without a server refresh.
  const expires = now + 180_000;
  return { props, staleDate: new Date(late ? expires : Math.min(arrival, expires)) };
}

/** Recheck at ETA to avoid removing an estimate for a full polling interval.
 * This timer runs in the foreground only. A timer alone cannot declare a delay. */
export function nextActivityRead(arrival: number | undefined, now: number) {
  const poll = 90_000;
  return arrival !== undefined && arrival > now ? Math.min(poll, arrival - now + 100) : poll;
}

interface DeliveryActivity {
  update(props: LiveDeliveryProps, staleDate: Date): Promise<void>;
  end(policy: 'immediate'): Promise<void>;
}

interface ActivityFactory {
  getInstances(): DeliveryActivity[];
  start(props: LiveDeliveryProps, url: string, staleDate: Date): unknown;
}

/** One generic link stays correct across app restarts and concurrent deliveries. */
export async function syncActivity(factory: ActivityFactory, snapshot: ReturnType<typeof liveDelivery>, canStart: boolean) {
  const [active, ...duplicates] = factory.getInstances();
  if (active && !snapshot) duplicates.push(active);
  await Promise.all(duplicates.map(activity => activity.end('immediate')));
  if (!snapshot) return;
  if (active) await active.update(snapshot.props, snapshot.staleDate);
  else if (canStart) factory.start(snapshot.props, 'sharmeats:///orders', snapshot.staleDate);
}
