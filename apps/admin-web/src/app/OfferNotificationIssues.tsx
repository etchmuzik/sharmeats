'use client';

import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

const reasons = {
  expired_unanswered: 'Offer expired without a response. Check whether this order needs another driver.',
  no_token: 'No registered device. The driver can see the offer in the driver app.',
  retry_pending: 'Push failed. A retry is pending while the offer remains open.',
  push_failed: 'Push attempts failed. Check the driver app or reassign the order.',
  push_suppressed: 'Push was suppressed. The in-app offer is available until expiry.',
  unconfirmed: 'No push confirmation yet. Check the driver app before the offer expires.',
};

type OfferIssue = { offer_id: string; order_code: string; driver_name: string; issue: keyof typeof reasons };

const states: Record<string,string> = {
  opened: 'Opened on device', app_received: 'Received in app', provider_accepted: 'Accepted by APNs or FCM', expo_accepted: 'Accepted by Expo',
  pending: 'Queued', unconfirmed: 'Provider response pending', retry_pending: 'Retry pending',
  no_recipient: 'No linked recipient', no_token: 'No registered device', failed: 'Push failed', expired: 'Expired or superseded', opted_out: 'Preference respected',
};
type Notice = { message_id: string; order_code: string; event: string; transport: string };
function audience(event: string) {
  if (event.endsWith('_merchant')) return 'Merchant order queue';
  if (event === 'new_offer' || event === 'order_ready_pickup' || event.endsWith('_driver')) return 'Driver app';
  return 'Customer order tracker';
}

export function OfferNotificationIssues() {
  const [issues, setIssues] = useState<OfferIssue[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  useEffect(() => {
    const db = createSupabaseBrowserClient();
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const grant = await db.rpc('ops_can', { p_capability: 'dispatch_orders' });
        if (!active) return;
        setAuthorized(grant.data === true && !grant.error);
        if (grant.error || grant.data !== true) {
          setIssues([]);
          setNotices([]);
          return;
        }
        const [offers, statuses] = await Promise.all([
          db.rpc('dispatch_offer_notification_issues'), db.rpc('dispatch_delivery_notice_status'),
        ]);
        if (active) {
          setLoaded(true);
          setFailed(Boolean(offers.error || statuses.error));
          setIssues(offers.error ? [] : (offers.data ?? []) as OfferIssue[]);
          setNotices(statuses.error ? [] : (statuses.data ?? []) as Notice[]);
        }
      } catch {
        if (active) { setFailed(true); setAuthorized(false); }
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  if (!authorized) return null;
  const unresolved = notices.filter((item) => ['failed','no_token','no_recipient','unconfirmed','retry_pending'].includes(item.transport));
  return (
    <section id="delivery-notifications" className="board-panel" aria-label="Delivery notifications">
      <div className="panel-heading"><h2>Delivery notifications</h2></div>
      {!failed && !loaded && <p>Checking delivery notifications…</p>}
      {!failed && loaded && issues.length === 0 && notices.length === 0 && <p>No delivery notifications need follow-up.</p>}
      {failed && <p role="status">Notification status is unavailable. Retrying automatically.</p>}
      {issues.map((item) => (
        <article className="order-ticket" key={item.offer_id}>
          <span className="ticket-code">{item.order_code}</span>
          <h3>{item.driver_name}</h3>
          <p>{reasons[item.issue]}</p>
        </article>
      ))}
      {unresolved.filter((item) => item.event !== 'new_offer').map((item) => (
        <article className="order-ticket" key={item.message_id}>
          <strong>{item.order_code} · {item.event.replaceAll('_',' ')}</strong>
          <p>{states[item.transport]} · {item.transport === 'no_recipient' ? 'Review order ownership and staffing.' : `In-app fallback: ${audience(item.event)}`}</p>
        </article>
      ))}
      {notices.length > 0 && <details>
        <summary>Recent notification activity ({notices.length})</summary>
        <p>Latest 100 messages and unresolved failures from the past 24 hours. A foreground app can confirm receipt. A tap records an open.</p>
        <ul>{notices.map((item) => <li key={item.message_id}>
          {item.order_code} · {item.event.replaceAll('_',' ')} · {states[item.transport] ?? item.transport}
        </li>)}</ul>
      </details>}
    </section>
  );
}
