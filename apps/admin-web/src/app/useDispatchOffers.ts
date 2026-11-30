'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { dispatchAttempts, readOffer, sendOffer, type DispatchAttempt, type OfferResult } from '@/lib/dispatchOffer';
import { safeDisplayError } from '@/lib/displayError';
import { useToast } from './Toast';

type Label = (english: string, arabic: string) => string;
type Pending = { attempt: DispatchAttempt; state: 'checking' | 'sending' | 'missing' | 'unknown' };

const receiptLabels: Record<string, [string, string]> = {
  offered: ['Offer sent. Awaiting the driver.', 'أُرسل العرض. في انتظار رد السائق.'],
  accepted: ['The driver accepted this offer.', 'قبِل السائق هذا العرض.'],
  completed: ['This driver completed the assignment.', 'أكمل السائق هذه المهمة.'],
  rejected: ['The driver declined this offer.', 'رفض السائق هذا العرض.'],
  expired: ['This offer expired.', 'انتهت مهلة هذا العرض.'],
  reassigned: ['This offer was reassigned.', 'أُعيد إسناد هذا العرض.'],
  removed: ['The original offer has been removed. Review the order.', 'أُزيل العرض الأصلي. راجع الطلب.'],
};

export function useDispatchOffers(client: SupabaseClient, operatorId: string, label: Label, refreshBoard: () => void) {
  const { toast } = useToast();
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const locks = useRef(new Set<string>());
  const active = useRef(true);
  const put = useCallback((attempt: DispatchAttempt, state: Pending['state']) => {
    if (active.current) setPending(previous => ({ ...previous, [attempt.orderId]: { attempt, state } }));
  }, []);

  const settle = useCallback(async (attempt: DispatchAttempt, outcome: OfferResult) => {
    if (outcome.kind !== 'receipt' && outcome.kind !== 'denied') { put(attempt, outcome.kind); return; }
    try { await dispatchAttempts.remove(attempt); } catch { put(attempt, 'unknown'); return; }
    if (!active.current) return;
    setPending(previous => {
      if (previous[attempt.orderId]?.attempt.requestId !== attempt.requestId) return previous;
      const next = { ...previous }; delete next[attempt.orderId]; return next;
    });
    if (outcome.kind === 'receipt') {
      const copy = receiptLabels[outcome.status] ?? ['Original offer verified. Review the order.', 'تم التحقق من العرض الأصلي. راجع الطلب.'];
      toast(attempt.shortCode + ' · ' + label(copy[0], copy[1]), 'success');
    } else {
      toast(attempt.shortCode + ' · ' + safeDisplayError(outcome.error, {
        fallback: label('Offer declined by the server. Check the order and driver before trying again.', 'تعذّر إرسال العرض. راجع الطلب وحالة السائق قبل المحاولة مجددًا.'),
        known: {
          SCHEDULED_DISPATCH_NOT_DUE: label('Driver offers open at the scheduled dispatch time.', 'تبدأ عروض السائقين في موعد التوزيع المجدول.'),
          OFFER_CHANGED: label('The active offer changed. Review the ticket.', 'تغيّر العرض الحالي. راجع الطلب.'),
          DRIVER_NOT_ELIGIBLE: label('This driver is no longer available. Choose an available driver.', 'لم يعد هذا السائق متاحًا. اختر سائقًا متاحًا.'),
        },
      }), 'error');
    }
    refreshBoard();
  }, [put, toast, label, refreshBoard]);

  const run = useCallback(async (proposal: DispatchAttempt, action: 'new' | 'check' | 'retry') => {
    if (locks.current.has(proposal.orderId)) return;
    locks.current.add(proposal.orderId);
    try {
      const { data, error } = await client.auth.getSession();
      if (error || data.session?.user.id !== proposal.operatorId) {
        if (active.current && action !== 'check') toast(label('Sign back in to verify this driver offer.', 'سجّل الدخول مجددًا للتحقق من عرض السائق.'), 'error');
        if (action !== 'new') put(proposal, 'unknown');
        return;
      }
      const attempt = action === 'new' ? await dispatchAttempts.reserve(proposal) : proposal;
      const checkOnly = action === 'check' || attempt.requestId !== proposal.requestId;
      put(attempt, checkOnly ? 'checking' : 'sending');
      const outcome = checkOnly ? await readOffer(client, attempt) : await sendOffer(client, attempt, action === 'retry');
      await settle(attempt, outcome);
    } catch {
      if (active.current) toast(label('This browser could not save the offer for recovery. Check browser storage and try again.', 'تعذّر حفظ العرض في المتصفح لاستعادته. تحقّق من مساحة التخزين وحاول مجددًا.'), 'error');
    } finally { locks.current.delete(proposal.orderId); }
  }, [client, label, put, settle, toast]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      if (document.visibilityState === 'hidden') return;
      let rows: DispatchAttempt[];
      try { rows = await dispatchAttempts.list(operatorId); } catch { return; }
      if (cancelled) return;
      // Another tab may already have verified and retired a saved attempt.
      const retained = new Set(rows.map(row => row.requestId));
      setPending(previous => {
        const entries = Object.entries(previous);
        const current = entries.filter(([id, value]) => locks.current.has(id) || retained.has(value.attempt.requestId));
        return entries.length === current.length ? previous : Object.fromEntries(current);
      });
      for (const attempt of rows) {
        if (navigator.onLine) void run(attempt, 'check');
        else if (!locks.current.has(attempt.orderId)) put(attempt, 'unknown');
      }
    };
    void restore();
    const timer = window.setInterval(restore, 30_000);
    window.addEventListener('online', restore);
    document.addEventListener('visibilitychange', restore);
    return () => {
      cancelled = true; window.clearInterval(timer);
      window.removeEventListener('online', restore); document.removeEventListener('visibilitychange', restore);
    };
  }, [operatorId, put, run]);

  function offer(orderId: string, shortCode: string, driverId: string, previousOfferId: string | null) {
    void run({ operatorId, requestId: crypto.randomUUID(), orderId, shortCode, driverId, previousOfferId }, 'new');
  }
  return { pending, offer, check: (attempt: DispatchAttempt) => run(attempt, 'check'),
    retry: (attempt: DispatchAttempt) => run(attempt, 'retry') };
}
