'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { hasErrorMarker, safeDisplayError } from '@/lib/displayError';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useToast } from '../Toast';
import type { Action, Placement, Slot, Venue } from './bookings';

type Mutation =
  | { p_restaurant_id: string; p_slot: Slot; p_starts_on: string; p_ends_on: string; p_fee_egp: number }
  | { p_id: string; p_action: Action | 'cancel_paid' };

export function useBookings() {
  const router = useRouter();
  const { label: t } = useOpsLanguage();
  const { toast } = useToast();
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'error'>('loading');
  const [snapshot, setSnapshot] = useState<{ rows: Placement[]; venues: Venue[]; at: Date } | null>(null);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const actor = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    setStatus('loading');
    try {
      const client = createSupabaseBrowserClient();
      const { data: { session }, error } = await client.auth.getSession();
      if (seq !== generation.current) return;
      if (error) throw error;
      if (!session) { setSnapshot(null); setStatus('denied'); router.replace('/login'); return; }
      if (session.user.id !== actor.current) {
        actor.current = session.user.id;
        setSnapshot(null);
      }
      const [profile, assurance] = await Promise.all([
        client.from('users').select('role').eq('id', session.user.id).single(),
        client.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (seq !== generation.current) return;
      if (profile.error || assurance.error) throw new Error();
      if (profile.data?.role !== 'admin') { setSnapshot(null); setStatus('denied'); return; }
      const gate = mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: true });
      if (gate === 'indeterminate') throw new Error();
      const redirect = mfaRouteRedirect('/sponsored', 'admin', gate);
      if (redirect) { setSnapshot(null); setStatus('denied'); router.replace(redirect); return; }

      const [history, restaurants] = await Promise.all([
        client.rpc('admin_sponsored_placements', {}, { count: 'exact' }),
        client.from('restaurants').select('id, name').eq('is_active', true)
          .eq('merchant_type', 'third_party').eq('vertical_id', 'food').order('name'),
      ]);
      if (seq !== generation.current) return;
      if (history.error) throw history.error;
      if (restaurants.error || !Array.isArray(restaurants.data) || !Array.isArray(history.data)) throw new Error();
      // PostgREST caps responses. Partial history would understate receipts and show occupied dates as free.
      const rows: Placement[] = history.data;
      while (history.count != null && rows.length < history.count) {
        const page = await client.rpc('admin_sponsored_placements').range(rows.length, history.count - 1);
        if (seq !== generation.current) return;
        if (page.error || !page.data?.length) throw new Error();
        rows.push(...page.data);
      }
      if (rows.some(r => !Number.isSafeInteger(r.fee_egp) || r.fee_egp < 1) ||
          new Set(rows.map(r => r.id)).size !== rows.length) throw new Error();
      setSnapshot({ rows, venues: restaurants.data, at: new Date() });
      setStatus('ready');
    } catch (error) {
      if (seq !== generation.current) return;
      setSnapshot(null);
      setStatus(['MFA_REQUIRED', 'NOT_AUTHORIZED', '42501'].some(marker => hasErrorMarker(error, marker)) ? 'denied' : 'error');
    }
  }, [router]);

  useEffect(() => {
    const invalidate = () => { generation.current++; };
    void refresh();
    const client = createSupabaseBrowserClient();
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && actor.current && session?.user.id !== actor.current)) {
        invalidate();
        setSnapshot(null);
        setStatus('denied');
        router.replace('/login');
      }
    });
    const resume = () => { if (!document.hidden && !writing.current) void refresh(); };
    document.addEventListener('visibilitychange', resume);
    return () => {
      invalidate();
      subscription.unsubscribe();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [refresh, router]);

  const save = async (params: Mutation, confirmation: string) => {
    if (writing.current || status !== 'ready' || !window.confirm(confirmation)) return false;
    const seq = generation.current;
    writing.current = true;
    setSaving(true);
    try {
      const client = createSupabaseBrowserClient();
      const booking = 'p_slot' in params;
      const { error, data } = booking
        ? await client.rpc('admin_book_sponsored_placement', params)
        : await client.rpc('admin_update_sponsored_placement', params);
      if (error) throw error;
      if (booking && !data) throw new Error();
      if (seq !== generation.current) return false;
      toast(booking ? t('Reserved. Record payment before the ad can appear.', 'تم الحجز. سجّل استلام المبلغ لعرض الإعلان.')
        : t('Booking updated.', 'تم تحديث الحجز.'), 'success');
      return true;
    } catch (error) {
      const denied = t('Sign in with a verified admin account to manage bookings.', 'سجّل الدخول بحساب مسؤول موثّق لإدارة الحجوزات.');
      if (seq === generation.current) toast(safeDisplayError(error, {
        known: {
          MFA_REQUIRED: denied, NOT_AUTHORIZED: denied, '42501': denied,
          SLOT_TAKEN: t('Those dates were just booked. Check availability again.', 'هذه الفترة محجوزة الآن. راجع التواريخ المتاحة.'),
          INVALID_BOOKING: t('Check the dates and total fee.', 'راجع التواريخ وإجمالي الرسوم.'),
          INELIGIBLE_RESTAURANT: t('This restaurant is no longer eligible.', 'لم يعد هذا المطعم مؤهلاً للإعلان.'),
          INVALID_ACTION: t('The booking changed. Check its latest status.', 'تغيّر الحجز. راجع حالته الحالية.'),
        },
        fallback: t('Update unconfirmed. Check the bookings before trying again.', 'لم نتأكد من التحديث. راجع الحجوزات قبل إعادة المحاولة.'),
      }), 'error');
      return false;
    } finally {
      // Even a dropped response may have committed. Read back before allowing another write.
      if (seq === generation.current) await refresh();
      writing.current = false;
      setSaving(false);
    }
  };

  return { status, snapshot, refresh, save, saving };
}
