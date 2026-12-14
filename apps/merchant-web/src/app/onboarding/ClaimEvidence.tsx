'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { RESTAURANT_DOC_TYPES, uploadKycDocument } from '@/lib/kyc';
import type { MyClaim } from '@/lib/claims';
import { useMerchantLanguage } from '../MerchantLanguage';

interface Status {
  verified: boolean;
  account_ready: boolean;
  payout_ready: boolean;
  docs: Record<string, 'pending' | 'approved' | 'rejected'>;
}

export function ClaimEvidence({ claim }: { claim: MyClaim }) {
  const { text } = useMerchantLanguage();
  const client = useMemo(() => createSupabaseBrowserClient(), []);
  const [status, setStatus] = useState<Status | null>(null);
  const [holder, setHolder] = useState('');
  const [wallet, setWallet] = useState('');
  const [bank, setBank] = useState(false);
  const [bankName, setBankName] = useState('');
  const [iban, setIban] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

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

  async function submit(doc?: string, file?: File) {
    if (busy || (doc && !file)) return;
    setBusy(true);
    setError(false);
    try {
      if (doc && file) {
        await uploadKycDocument(client, claim.restaurant_id, doc, file, claim.claim_id);
      } else {
        const { error } = await client.rpc('submit_claim_evidence', {
          p_claim_id: claim.claim_id, p_holder: holder.trim(),
          ...(bank ? { p_bank_name: bankName.trim(), p_iban: iban.trim() } : { p_wallet: wallet.trim() }),
        });
        if (error) throw error;
        setHolder('');
        setBankName('');
        setIban('');
        setWallet('');
      }
    } catch { setError(true); }
    finally { await refresh(); setBusy(false); }
  }

  const failure = error && <p role="alert" className="text-red">{text(
    'Could not verify the submission. Check your details and refresh before retrying.',
    'تعذّر تأكيد الإرسال. راجع بياناتك وحدّث الصفحة قبل المحاولة مرة أخرى.',
  )}</p>;
  if (!status) return failure || null;
  if (!status.account_ready) return <p>{text('Confirm your email and check that your claim is current.', 'أكّد بريدك وتحقق من صلاحية الطلب.')}</p>;
  if (!status.verified) return <p>{text('Document uploads unlock after the team verifies your authority.', 'سيتاح رفع المستندات بعد التحقق من صلاحيتك لإدارة المطعم.')}</p>;

  return (
    <section className="space-y-4 rounded-xl border border-line p-4 text-sm">
      <h2 className="font-bold">{text('Business documents', 'مستندات المطعم')}</h2>
      <p>{text('JPG, PNG or WebP up to 5 MB each.', 'صور JPG أو PNG أو WebP بحد أقصى ٥ ميجابايت لكل صورة.')}</p>
      {RESTAURANT_DOC_TYPES.map(doc => {
        const state = status.docs[doc.key];
        return <label key={doc.key} className="block">
          {text(doc.label, doc.hint)} · {state === 'approved' ? text('Approved', 'مقبول')
            : state === 'pending' ? text('Under review', 'قيد المراجعة')
              : state === 'rejected' ? text('Please upload again', 'أعد الرفع') : text('Required', 'مطلوب')}
          {(!state || state === 'rejected') && <input type="file" accept="image/jpeg,image/png,image/webp"
            className="mt-1 block w-full" disabled={busy}
            onChange={e => { void submit(doc.key, e.target.files?.[0]); e.target.value = ''; }} />}
        </label>;
      })}
      {status.payout_ready ? <p>{text('Payout details submitted for review.', 'أُرسلت بيانات الدفع للمراجعة.')}</p> :
        <form className="merchant-fields" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <label htmlFor="method">{text('Payout method', 'طريقة استلام المستحقات')}</label>
          <select id="method" value={bank ? 'bank' : 'wallet'} onChange={e => setBank(e.target.value === 'bank')}>
            <option value="wallet">{text('Mobile wallet', 'محفظة موبايل')}</option>
            <option value="bank">{text('Bank transfer', 'تحويل بنكي')}</option>
          </select>
          <label htmlFor="holder">{text('Registered account holder', 'اسم صاحب الحساب المسجّل')}</label>
          <input id="holder" required minLength={2} maxLength={120} value={holder} autoComplete="off"
            className="rounded-lg border border-line p-2" onChange={e => setHolder(e.target.value)} />
          {bank ? <>
            <label htmlFor="bank">{text('Bank name', 'اسم البنك')}</label>
            <input id="bank" required minLength={2} maxLength={120} value={bankName} autoComplete="off"
              className="rounded-lg border border-line p-2" onChange={e => setBankName(e.target.value)} />
            <label htmlFor="iban">{text('Egyptian IBAN (EG + 27 digits)', 'رقم الحساب الدولي (EG ثم ٢٧ رقمًا)')}</label>
            <input id="iban" dir="ltr" required maxLength={50} value={iban} autoComplete="off"
              className="rounded-lg border border-line p-2" onChange={e => setIban(e.target.value)} />
          </> : <>
          <label htmlFor="wallet">{text('Egyptian mobile wallet for payouts', 'رقم محفظة الموبايل المصرية لاستلام المستحقات')}</label>
          <input id="wallet" type="tel" required maxLength={20} value={wallet} autoComplete="off"
            className="rounded-lg border border-line p-2" onChange={e => setWallet(e.target.value)} />
          </>}
          <p>{text('Verify carefully. Changes require a new review.', 'راجع الرقم جيدًا. أي تغيير يحتاج إلى مراجعة جديدة.')}</p>
          <button type="submit" disabled={busy}>{text('Submit payout details', 'إرسال بيانات الاستلام')}</button>
        </form>}
      {failure}
    </section>
  );
}
