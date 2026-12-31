'use client';

import { useEffect, useRef, useState } from 'react';
import { retryableSend } from '@sharmeats/order-chat';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { listMessages, markRead, mergeMessages, sendMessage, type ChatMessage } from '@/lib/orderChat';
import { useMerchantLanguage } from './MerchantLanguage';

/**
 * One order's chat with the customer and the rider. `changed` goes up when there
 * may be something new. Messages are marked read only while the page is in view.
 */
export function OrderChat({ orderId, shortCode, changed, onRead, onClose }: {
  orderId: string;
  shortCode: string | null;
  changed: number;
  onRead: () => void;
  onClose: () => void;
}) {
  const { text, language, direction } = useMerchantLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>();
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const attempt = useRef(retryableSend());
  const marked = useRef(new Set<string>());
  const read = useRef(onRead);
  read.current = onRead;
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const client = createSupabaseBrowserClient();
    listMessages(client, orderId).then(async rows => {
      if (!active) return;
      setMessages(current => mergeMessages(current ?? [], rows));
      setFailed(false);
      const unseen = rows.filter(row => row.sender_role !== 'merchant_staff' && !marked.current.has(row.id));
      if (!unseen.length || document.visibilityState !== 'visible') return;
      for (const row of unseen) marked.current.add(row.id);
      try { await markRead(client, orderId); read.current(); }
      catch { for (const row of unseen) marked.current.delete(row.id); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [orderId, changed, retry]);

  const count = messages?.length ?? 0;
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [count]);

  async function send() {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setSendFailed(false);
    try {
      const row = await sendMessage(createSupabaseBrowserClient(), orderId, body, attempt.current.idFor(body));
      attempt.current.sent();
      setMessages(current => mergeMessages(current ?? [], [row]));
      setDraft('');
    } catch { setSendFailed(true); }
    finally { setSending(false); }
  }

  const names: Record<string, string> = {
    customer: text('Customer', 'العميل'), driver: text('Rider', 'السائق'),
    merchant_staff: text('Restaurant', 'المطعم'),
  };
  return (
    <section className="order-chat" dir={direction} lang={language}
      aria-label={`${text('Messages for order', 'رسائل الطلب')} ${shortCode ?? ''}`}>
      <div className="order-chat-head">
        <h4>{text('Messages', 'الرسائل')}</h4>
        <button type="button" onClick={onClose}>{text('Close', 'إغلاق')}</button>
      </div>
      <p className="order-chat-note">{text('The customer and the assigned rider can read this chat.', 'يستطيع العميل والسائق المعيّن قراءة هذه المحادثة.')}</p>
      {failed && <p role="alert">{text('Could not refresh the chat.', 'تعذّر تحديث المحادثة.')}{' '}
        <button type="button" onClick={() => setRetry(value => value + 1)}>{text('Try again', 'حاول مرة أخرى')}</button></p>}
      {!messages ? !failed && <p role="status">{text('Loading messages…', 'جارٍ تحميل الرسائل…')}</p> :
        <div ref={list} className="order-chat-list" role="log" tabIndex={0} aria-label={text('Messages', 'الرسائل')}>
          {!count && <p>{text('No messages yet.', 'لا توجد رسائل بعد.')}</p>}
          {messages.map(row => (
            <div key={row.id} className={row.sender_role === 'merchant_staff' ? 'order-chat-row mine' : 'order-chat-row'}>
              <span>{names[row.sender_role] ?? text('Support', 'الدعم')} · <time dateTime={row.created_at}>
                {new Date(row.created_at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' })}
              </time></span>
              <p dir="auto">{row.body}</p>
            </div>
          ))}
        </div>}
      {sendFailed && <p role="alert">{text('Could not confirm your message was sent. Press Send to try again. It won’t be sent twice.', 'تعذّر تأكيد إرسال رسالتك. اضغط إرسال للمحاولة مجددًا، ولن تُرسل مرتين.')}</p>}
      <form className="order-chat-form" onSubmit={event => { event.preventDefault(); void send(); }}>
        <textarea dir="auto" rows={2} maxLength={2000} value={draft} disabled={sending}
          aria-label={text('Write a message', 'اكتب رسالة')} placeholder={text('Write a message', 'اكتب رسالة')}
          onChange={event => { setDraft(event.target.value); setSendFailed(false); }} />
        <button type="submit" className="ticket-action primary" disabled={!draft.trim() || sending}>{text('Send', 'إرسال')}</button>
      </form>
    </section>
  );
}
