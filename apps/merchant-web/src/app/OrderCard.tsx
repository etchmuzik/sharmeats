'use client';

import { useId, useState } from 'react';
import type { MerchantOrder } from '@/lib/types';
import { Icon } from './Icon';

interface PrimaryAction {
  label: string;
  run: () => void;
}

export function OrderCard({
  order,
  isNew,
  nowMs,
  onAccept,
  onReject,
  onPrimary,
}: {
  order: MerchantOrder;
  isNew?: boolean;
  /** When set (incoming column), shows the elapsed-since-placed urgency chip. */
  nowMs?: number;
  onAccept?: () => void;
  onReject?: (reason?: string) => void;
  onPrimary?: PrimaryAction;
}) {
  // Inline reject-reason (replaces a blocking window.prompt, which can be
  // disabled in webviews and halts the whole queue).
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const addr = order.address_snapshot;
  const addrLine =
    addr?.kind === 'hotel'
      ? `${addr.hotelName ?? 'Hotel'} · Room ${addr.roomNumber ?? '—'}`
      : addr?.kind === 'street'
        ? `${addr.streetText ?? ''} ${addr.building ?? ''} ${addr.apartment ?? ''}`.trim()
        : addr?.kind === 'beach_pin'
          ? `Beach · ${addr.beachName ?? ''}`
          : (addr?.label ?? 'Address');

  return (
    <article aria-label={`Order ${order.short_code}`}
      className={`merchant-ticket ${
        isNew ? 'pulse-new border-accent' : 'border-line'
      }`}
    >
      <div className="ticket-top">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="ticket-code">{order.short_code}</h3>
            {nowMs !== undefined && <ElapsedChip placedAt={order.placed_at} nowMs={nowMs} />}
          </div>
          <div className="text-xs text-ink3">
            {new Date(order.placed_at).toLocaleTimeString([], {
              hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo',
            })}
            {order.scheduled_for && (
              <span className="ml-1 text-amber">
                · scheduled {new Date(order.scheduled_for).toLocaleTimeString([], {
                  hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo',
                })}
              </span>
            )}
          </div>
        </div>
        <div className="text-right">
          <div className="ticket-total">{order.total_egp.toLocaleString('en-US')} <small>EGP</small></div>
          <PaymentBadge order={order} />
        </div>
      </div>

      <div className="ticket-items">
        {order.items?.map((it, i) => (
          <div key={i} className="text-sm">
            <span className="ticket-qty">{it.quantity}×</span> <bdi>{it.name}</bdi>
            {it.modifierChoices && it.modifierChoices.length > 0 && (
              <span className="text-ink3">
                {' '}
                ({it.modifierChoices.map((m) => m.optionName).filter(Boolean).join(', ')})
              </span>
            )}
            {it.notes && <div className="pl-5 text-xs italic text-amber">“{it.notes}”</div>}
          </div>
        ))}
      </div>

      {order.kitchen_notes && (
        <div className="mt-2 rounded-lg bg-amber/10 px-3 py-2 text-xs text-amber">
          Kitchen note: {order.kitchen_notes}
        </div>
      )}

      <div className="ticket-address">
        <Icon name="location" size={13} className="shrink-0 text-ink3" />
        <span className="min-w-0 break-words" dir="auto">{addrLine}</span>
        <span className="ticket-fleet">
          {order.fulfillment_type === 'self_delivery' ? 'self-delivery' : 'platform fleet'}
        </span>
      </div>

      {/* Inline reject reason — progressive disclosure, no blocking prompt. */}
      {rejecting && onReject ? (
        <div className="mt-3 rounded-xl border border-red/40 bg-redsoft/40 p-3">
          <label htmlFor={reasonId} className="text-xs font-semibold text-red">Reason for rejecting (optional)</label>
          <input
            id={reasonId}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onReject(reason.trim() || undefined)}
            placeholder="e.g. out of stock, kitchen closing"
            className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-red"
          />
          <div className="mt-2 flex gap-2">
            <button
              onClick={() => {
                setRejecting(false);
                setReason('');
              }}
              className="flex-1 rounded-lg border border-line py-2 text-sm font-semibold text-ink2"
            >
              Cancel
            </button>
            <button
              onClick={() => onReject(reason.trim() || undefined)}
              className="flex-1 rounded-lg bg-red py-2 text-sm font-semibold text-white"
            >
              Confirm reject
            </button>
          </div>
        </div>
      ) : (
        (onAccept || onReject || onPrimary) && (
          <div className="mt-3 flex gap-2">
            {onReject && (
              <button
                onClick={() => setRejecting(true)}
                className="ticket-action secondary"
              >
                Reject
              </button>
            )}
            {onAccept && (
              <button
                onClick={onAccept}
                className="ticket-action accept"
              >
                Accept
              </button>
            )}
            {onPrimary && (
              <button
                onClick={onPrimary.run}
                className="ticket-action primary"
              >
                {onPrimary.label}
              </button>
            )}
          </div>
        )
      )}
    </article>
  );
}

/**
 * Minutes since the order was placed, color-stepped so a stale NEW order
 * screams: neutral under 5m, amber 5-10m, red past 10m.
 */
function ElapsedChip({ placedAt, nowMs }: { placedAt: string; nowMs: number }) {
  const mins = Math.max(0, Math.floor((nowMs - new Date(placedAt).getTime()) / 60_000));
  const style =
    mins > 10 ? 'bg-redsoft text-red' : mins >= 5 ? 'bg-amber/10 text-amber' : 'bg-sand text-ink2';
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style}`}>{mins}m</span>;
}

function PaymentBadge({ order }: { order: MerchantOrder }) {
  if (order.payment_method === 'cash_on_delivery') {
    return <span className="text-xs font-semibold text-sea">Cash on delivery</span>;
  }
  return (
    <span
      className={`text-xs font-semibold ${
        order.payment_status === 'paid' ? 'text-green' : 'text-amber'
      }`}
    >
      Card · {order.payment_status === 'paid' ? 'paid' : order.payment_status}
    </span>
  );
}
