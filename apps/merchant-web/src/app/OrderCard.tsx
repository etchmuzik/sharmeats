'use client';

import { useId, useState } from 'react';
import { isKitchenHeld, kitchenReadyBy, kitchenStartAt } from '@sharmeats/kitchen-queue';
import type { MerchantOrder } from '@/lib/types';
import { useMerchantLanguage } from './MerchantLanguage';
import { Icon } from './Icon';
import { needsItemRequestReadback } from '@/lib/itemRequestReadback';
import { ItemRecovery } from './ItemRecovery';
import { HandoffRequest } from './HandoffRequest';
import { OrderChat } from './OrderChat';

interface PrimaryAction {
  label: string;
  run: () => void;
}


export interface OrderChatControls {
  unread: number;
  changed: number;
  onRead: () => void;
}

export function OrderCard({
  order,
  brandName,
  isNew,
  busy = false,
  checkTicket,
  nowMs,
  onAccept,
  onReject,
  onPrimary,
  onCollect,
  chat,
}: {
  order: MerchantOrder;
  brandName?: string;
  isNew?: boolean;
  busy?: boolean;
  checkTicket?: () => void;
  /** Shared queue clock for elapsed and due-time displays. */
  nowMs?: number;
  onAccept?: () => void;
  onReject?: (reason?: string) => void;
  onPrimary?: PrimaryAction;
  onCollect?: () => void;
  chat?: OrderChatControls;
}) {
  // Inline reject-reason (replaces a blocking window.prompt, which can be
  // disabled in webviews and halts the whole queue).
  const [chatOpen, setChatOpen] = useState(false);
  const [localHold, setLocalHold] = useState(() => needsItemRequestReadback(order.id));
  const [confirmingCash, setConfirmingCash] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const reasonId = useId();
  const { language, direction, text } = useMerchantLanguage();
  const disableAction = busy || !!checkTicket;
  const addr = order.address_snapshot;
  const parts: (string | null | undefined)[] = [];
  if (addr?.kind === 'hotel') {
    parts.push(addr.hotel_name || addr.hotelName || addr.label || text('Hotel', 'فندق'));
    const room = addr.room_number || addr.roomNumber;
    if (room) parts.push(`${text('Room', 'الغرفة')} ${room}`);
    if (addr.handoff === 'lobby') parts.push(text('Lobby', 'بهو الفندق'));
    if (addr.handoff === 'reception') parts.push(text('Reception', 'الاستقبال'));
    if (addr.handoff === 'poolside') parts.push(text('Poolside', 'بجوار حمام السباحة'));
  } else if (addr?.kind === 'street') {
    parts.push(addr.street_text || addr.streetText || addr.label, addr.building);
    if (addr.apartment) parts.push(`${text('Apartment', 'شقة')} ${addr.apartment}`);
  } else {
    parts.push(addr?.beach_name || addr?.beachName || addr?.label);
  }
  parts.push(addr?.landmark);
  const addrLine = parts.filter(Boolean).join(' · ') || text('Address', 'العنوان');
  const allergens: Record<string, string> = {
    nuts: text('Nuts', 'مكسرات'), gluten: text('Gluten', 'جلوتين'), dairy: text('Dairy', 'ألبان'),
    shellfish: text('Shellfish', 'محاريات'), eggs: text('Eggs', 'بيض'), soy: text('Soy', 'صويا'),
    spicy: text('Spicy', 'حار'), sesame: text('Sesame', 'سمسم'),
  };
  return (
    <article id={`order-${order.id}`} tabIndex={-1} aria-busy={busy} lang={language} dir={direction} aria-label={`${text("Order", "طلب")} ${order.short_code}`}
      className={`merchant-ticket ${
        isNew ? 'pulse-new border-accent' : 'border-line'
      }`}
    >
      {brandName && <strong className="ticket-brand" dir="auto">{brandName}</strong>}
      <div className="ticket-top">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="ticket-code">{order.short_code}</h3>
            {order.status === 'placed' && nowMs !== undefined && <ElapsedChip placedAt={order.placed_at} nowMs={nowMs} />}
          </div>
          <div className="text-xs text-ink3">
            {new Date(order.placed_at).toLocaleTimeString(language, {
              hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo',
            })}
            {order.scheduled_for && (
              <time dateTime={order.scheduled_for} className="ms-1 text-amber">
                · {text('Scheduled for', 'موعد الطلب')} {new Date(order.scheduled_for).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-GB', {
                  timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                })} {text('(Cairo time)', 'بتوقيت القاهرة')}
              </time>
            )}
          </div>
        </div>
        <div className="text-end">
          <div className="ticket-total">{order.total_egp.toLocaleString(language)} <small>{text('EGP', 'ج.م.')}</small></div>
          <PaymentBadge order={order} />
        </div>
      </div>

      {['placed', 'accepted', 'preparing'].includes(order.status) && <KitchenTiming order={order} nowMs={nowMs} />}
      {!!order.aggregate_allergens?.length && (
        <p className="mt-2 rounded-lg bg-redsoft px-3 py-2 text-sm font-bold text-red">
          {text('Allergy alert', 'تنبيه حساسية')} · {order.aggregate_allergens.map(key => allergens[key] ?? key).join(text(', ', '، '))}
        </p>
      )}
      <div className="ticket-items">
        {order.items?.map((it, i) => (
          <div key={i} className="text-sm">
            <span className="ticket-qty">{it.quantity}×</span> <bdi>{it.name}</bdi>
            {it.modifierChoices && it.modifierChoices.length > 0 && (
              <ul className="ps-5 text-ink2">
                {it.modifierChoices.map((m, index) => m.optionName && (
                  <li key={index}><bdi>{m.modifierName ? `${m.modifierName}: ${m.optionName}` : m.optionName}</bdi></li>
                ))}
              </ul>
            )}
            {it.notes && <div className="ps-5 text-xs italic text-amber"><bdi className="whitespace-pre-line">“{it.notes}”</bdi></div>}
          </div>
        ))}
      </div>

      {checkTicket && <div className="mt-3 rounded-lg border border-line p-3">
        <p role="status">{text('Checking the last change before another action.', 'جارٍ التحقق من آخر تغيير قبل تنفيذ إجراء جديد.')}</p>
        <button type="button" className="ticket-action secondary" disabled={busy} onClick={checkTicket}>
          {text('Check ticket status', 'تحقق من حالة الطلب')}
        </button>
      </div>}
      {!checkTicket && order.handoff_issue_id && ['accepted','preparing','ready'].includes(order.status) &&
        <HandoffRequest key={order.handoff_issue_id} issueId={order.handoff_issue_id} orderId={order.id} />}
      {!checkTicket && ['accepted','preparing'].includes(order.status) && <ItemRecovery order={order} onHold={setLocalHold} />}
      {order.kitchen_notes && (
        <div className="mt-2 rounded-lg bg-amber/10 px-3 py-2 text-xs text-amber">
          {text('Kitchen note', 'ملاحظة للمطبخ')} · <bdi className="whitespace-pre-line">{order.kitchen_notes}</bdi>
        </div>
      )}

      <div className="ticket-address">
        <Icon name="location" size={13} className="shrink-0 text-ink3" />
        <span className="min-w-0 break-words" dir="auto">{addrLine}</span>
        <span className="ticket-fleet">
          {order.fulfillment_type === 'self_delivery' ? text('self-delivery', 'توصيل المطعم') : text('platform fleet', 'توصيل المنصة')}
        </span>
      </div>

      {chat && (chatOpen
        ? <OrderChat orderId={order.id} shortCode={order.short_code} changed={chat.changed} onRead={chat.onRead} onClose={() => setChatOpen(false)} />
        : <button type="button" className={`ticket-chat${chat.unread ? ' unread' : ''}`} onClick={() => setChatOpen(true)}>
            {text('Messages', 'الرسائل')}{chat.unread > 0 && <b>{text(`${chat.unread} new`, `${chat.unread.toLocaleString(language)} جديدة`)}</b>}
          </button>)}

      {onCollect && <div className="mt-3">
        {confirmingCash ? <div>
          <p>{text(`Have you received EGP ${order.total_egp} for this delivery?`, `هل استلمت ${order.total_egp} ج.م. لهذا الطلب؟`)}</p>
          <div className="mt-2 flex gap-2">
            <button className="ticket-action secondary" disabled={disableAction} onClick={() => setConfirmingCash(false)}>{text('Cancel', 'إلغاء')}</button>
            <button className="ticket-action primary" disabled={disableAction} onClick={onCollect}>{text('Yes, cash received', 'نعم، استلمت المبلغ')}</button>
          </div>
        </div> : <button className="ticket-action primary" disabled={disableAction} onClick={() => setConfirmingCash(true)}>{text('Record cash collection', 'تسجيل تحصيل المبلغ')}</button>}
      </div>}

      {/* Inline reject reason — progressive disclosure, no blocking prompt. */}
      {rejecting && onReject ? (
        <div className="mt-3 rounded-xl border border-red/40 bg-redsoft/40 p-3">
          <label htmlFor={reasonId} className="text-xs font-semibold text-red">{text("Reason for rejecting (optional)", "سبب الرفض (اختياري)")}</label>
          <input
            id={reasonId}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !disableAction && onReject(reason.trim() || undefined)}
            placeholder={text('e.g. out of stock, kitchen closing', 'مثلاً نفد الصنف أو المطبخ مغلق')}
            className="mt-2 w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-red"
          />
          <div className="mt-2 flex gap-2">
            <button
              disabled={disableAction}
              onClick={() => {
                setRejecting(false);
                setReason('');
              }}
              className="flex-1 rounded-lg border border-line py-2 text-sm font-semibold text-ink2"
            >
              {text("Cancel", "إلغاء")}
            </button>
            <button
              disabled={disableAction}
              onClick={() => onReject(reason.trim() || undefined)}
              className="flex-1 rounded-lg bg-red py-2 text-sm font-semibold text-white"
            >
              {text("Confirm reject", "تأكيد الرفض")}
            </button>
          </div>
        </div>
      ) : (
        (onAccept || onReject || onPrimary) && (
          <div className="mt-3 flex gap-2">
            {onReject && (
              <button
                disabled={disableAction}
              onClick={() => setRejecting(true)}
                className="ticket-action secondary"
              >
                {text("Reject", "رفض")}
              </button>
            )}
            {onAccept && (
              <button
                disabled={disableAction}
              onClick={onAccept}
                className="ticket-action accept"
              >
                {text("Accept", "قبول")}
              </button>
            )}
            {onPrimary && !localHold && !order.item_recovery_id && (
              <button
                disabled={disableAction}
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

function KitchenTiming({ order, nowMs }: { order: MerchantOrder; nowMs?: number }) {
  const { language, text } = useMerchantLanguage();
  const start = kitchenStartAt(order);
  const ready = kitchenReadyBy(order);
  const showStart = start !== null && !!order.scheduled_for && order.status !== 'preparing';
  if (!showStart && ready === null) return null;
  const formatTime = (ms: number) => new Date(ms).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  const late = nowMs !== undefined && ready !== null && nowMs > ready && !isKitchenHeld(order);
  return <dl className="mt-2 rounded-lg bg-sand px-3 py-2 text-sm text-ink2" aria-label={text('Kitchen timing in Cairo', 'مواعيد المطبخ بتوقيت القاهرة')}>
    {showStart && <div className="flex flex-wrap justify-between gap-x-2">
      <dt>{text('Start prep', 'بدء التحضير')}</dt>
      <dd><time data-testid="kitchen-start-at" dateTime={new Date(start).toISOString()}>{formatTime(start)}</time></dd>
    </div>}
    {ready !== null && <div className={`flex flex-wrap justify-between gap-x-2 ${late ? 'font-bold text-red' : ''}`}>
      <dt>{late ? text('Ready target passed', 'تجاوز موعد الجاهزية') : text('Ready by', 'موعد الجاهزية')}</dt>
      <dd><time data-testid="kitchen-ready-by" dateTime={new Date(ready).toISOString()}>{formatTime(ready)}</time></dd>
    </div>}
  </dl>;
}

/**
 * Minutes since the order was placed, color-stepped so a stale NEW order
 * screams: neutral under 5m, amber 5-10m, red past 10m.
 */
function ElapsedChip({ placedAt, nowMs }: { placedAt: string; nowMs: number }) {
  const { text } = useMerchantLanguage();
  const mins = Math.max(0, Math.floor((nowMs - new Date(placedAt).getTime()) / 60_000));
  const style =
    mins > 10 ? 'bg-redsoft text-red' : mins >= 5 ? 'bg-amber/10 text-amber' : 'bg-sand text-ink2';
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style}`}>{mins}{text('m', ' د')}</span>;
}

function PaymentBadge({ order }: { order: MerchantOrder }) {
  const { text } = useMerchantLanguage();
  if (order.payment_method === 'cash_on_delivery') {
    return <span className="text-xs font-semibold text-sea">{text('Cash on delivery', 'الدفع عند الاستلام')}</span>;
  }
  return (
    <span
      className={`text-xs font-semibold ${
        order.payment_status === 'paid' ? 'text-green' : 'text-amber'
      }`}
    >
      {text('Card', 'بطاقة')} · {{ paid: text('paid', 'مدفوع'), pending: text('pending', 'قيد الانتظار'), failed: text('failed', 'فشل'), refunded: text('refunded', 'تم رد المبلغ') }[order.payment_status]}
    </span>
  );
}
