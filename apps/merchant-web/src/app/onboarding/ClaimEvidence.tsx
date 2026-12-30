'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { RESTAURANT_DOC_TYPES, UnusablePhotoError, refusalReason, uploadKycDocument } from '@/lib/kyc';
import type { MyClaim } from '@/lib/claims';
import { useMerchantLanguage } from '../MerchantLanguage';
import { type PayoutArgs, PayoutForm } from './PayoutForm';

interface Status {
  verified: boolean;
  account_ready: boolean;
  payout_ready: boolean;
  docs: Record<string, 'pending' | 'approved' | 'rejected'>;
  /** Why each refused document was refused; absent on an older database. */
  notes?: Record<string, string>;
  /** Absent on an older database, which always needs the documents. */
  docs_required?: boolean;
}

export function ClaimEvidence({ claim }: { claim: MyClaim }) {
  const { text, language } = useMerchantLanguage();
  const client = useMemo(() => createSupabaseBrowserClient(), []);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<false | true | 'photo'>(false);

  const refresh = useCallback(async () => {
    const { data, error } = await client.rpc('claim_review_status', { p_claim_id: claim.claim_id });
    setStatus(error ? null : data);
    if (error) setError(true);
  }, [client, claim.claim_id]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function submit(work: () => Promise<void>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(false);
    try {
      await work();
      return true;
    } catch (e) { setError(e instanceof UnusablePhotoError ? 'photo' : true); return false; }
    finally { await refresh(); setBusy(false); }
  }

  const upload = (doc: string, file: File | undefined) => {
    if (file) void submit(async () => { await uploadKycDocument(client, claim.restaurant_id, doc, file, claim.claim_id); });
  };
  const sendPayout = (payout: PayoutArgs) => submit(async () => {
    const { error } = await client.rpc('submit_claim_evidence', { p_claim_id: claim.claim_id, ...payout });
    if (error) throw error;
  });

  const failure = error && <p role="alert" className="text-red">{error === 'photo' ? text(
    'That file cannot be used. Take a photo of the document, or choose a JPG or PNG picture.',
    'لا يمكن استخدام هذا الملف. صوّر المستند أو اختر صورة JPG أو PNG.',
  ) : text(
    'Could not verify the submission. Check your details and refresh before retrying.',
    'تعذّر تأكيد الإرسال. راجع بياناتك وحدّث الصفحة قبل المحاولة مرة أخرى.',
  )}</p>;
  if (!status) return failure || null;
  if (!status.account_ready) return <p>{text('Confirm your email and check that your claim is current.', 'أكّد بريدك وتحقق من صلاحية الطلب.')}</p>;
  const papersNeeded = status.docs_required !== false;
  if (!status.verified) return <p>{papersNeeded
    ? text('Document uploads unlock after the team verifies your authority.', 'سيتاح رفع المستندات بعد التحقق من صلاحيتك لإدارة المطعم.')
    : text('We check with the restaurant that you run it. Then you add your payout details here.', 'نتأكد مع المطعم من أنك تديره، ثم تضيف بيانات استلام مستحقاتك هنا.')}</p>;

  const payout = status.payout_ready ? <p>{text('Payout details submitted for review.', 'أُرسلت بيانات الدفع للمراجعة.')}</p> :
    <PayoutForm busy={busy} onSubmit={sendPayout} />;

  return (
    <section className="space-y-4 rounded-xl border border-line p-4 text-sm">
      {!papersNeeded && payout}
      <h2 className="font-bold">{papersNeeded ? text('Business documents', 'مستندات المطعم') : text('Business papers can come later', 'مستندات المطعم يمكن إضافتها لاحقًا')}</h2>
      {!papersNeeded && <p>{text('You can open without them. Add them now or after you open.', 'يمكنك الفتح بدونها. أضفها الآن أو بعد الفتح.')}</p>}
      <p>{text('JPG, PNG or WebP up to 5 MB each.', 'صور JPG أو PNG أو WebP بحد أقصى ٥ ميجابايت لكل صورة.')}</p>
      {RESTAURANT_DOC_TYPES.map(doc => {
        const state = status.docs[doc.key];
        const why = state === 'rejected' ? refusalReason(status.notes?.[doc.key], language === 'ar') : null;
        return <label key={doc.key} className="block">
          {text(doc.label, doc.hint)} · {state === 'approved' ? text('Approved', 'مقبول')
            : state === 'pending' ? text('Under review', 'قيد المراجعة')
              : state === 'rejected' ? text('Please upload again', 'أعد الرفع') : papersNeeded ? text('Required', 'مطلوب') : text('Not sent', 'لم يُرسل')}
          {why && <span className="block text-red">{why}</span>}
          {(!state || state === 'rejected') && <input type="file" accept="image/jpeg,image/png,image/webp"
            className="mt-1 block w-full" disabled={busy}
            onChange={e => { upload(doc.key, e.target.files?.[0]); e.target.value = ''; }} />}
        </label>;
      })}
      {papersNeeded && payout}
      {failure}
    </section>
  );
}
