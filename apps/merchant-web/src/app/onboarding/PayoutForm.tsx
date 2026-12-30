'use client';

import { useState } from 'react';
import { useMerchantLanguage } from '../MerchantLanguage';

/** Named so it can be spread straight into submit_claim_evidence or submit_partner_payout. */
export type PayoutArgs = { p_holder: string } & ({ p_wallet: string } | { p_bank_name: string; p_iban: string });

/** Where a restaurant is paid. `onSubmit` resolves true once the details are stored, which clears the form. */
export function PayoutForm({ busy, onSubmit }: { busy: boolean; onSubmit: (args: PayoutArgs) => Promise<boolean> }) {
  const { text } = useMerchantLanguage();
  const [holder, setHolder] = useState('');
  const [wallet, setWallet] = useState('');
  const [bank, setBank] = useState(false);
  const [bankName, setBankName] = useState('');
  const [iban, setIban] = useState('');

  async function submit() {
    if (busy) return;
    const saved = await onSubmit({
      p_holder: holder.trim(),
      ...(bank ? { p_bank_name: bankName.trim(), p_iban: iban.trim() } : { p_wallet: wallet.trim() }),
    });
    if (!saved) return;
    setHolder('');
    setBankName('');
    setIban('');
    setWallet('');
  }

  return (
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
    </form>
  );
}
