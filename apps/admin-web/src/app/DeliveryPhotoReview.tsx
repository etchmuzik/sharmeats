'use client';

import { useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { submitDeliveryPhotoReview, type PhotoReviewSource } from '@/lib/deliveryPhotoReview';

export function DeliveryPhotoReview({ orderId, episode, arabic, onVerified }: {
  orderId: string; episode: number; arabic: boolean; onVerified: (alternative: boolean) => void;
}) {
  const text = (en: string, ar: string) => arabic ? ar : en;
  const [alternative, setAlternative] = useState(false);
  const [source, setSource] = useState<PhotoReviewSource>('customer_confirmation');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [message, setMessage] = useState('');
  async function submit(action: PhotoReviewSource) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setMessage('');
    try {
      const sb = createSupabaseBrowserClient();
      const result = await submitDeliveryPhotoReview((name, args) => sb.rpc(name, args), orderId, episode, action, reference.trim());
      if (result === 'awaiting_upload') {
        setMessage(text('No uploaded photo is confirmed. Ask the assigned driver to reconnect and open the driver app.', 'لم يتأكد رفع الصورة. اطلب من السائق المعيّن الاتصال بالإنترنت وفتح تطبيق السائق.'));
      } else onVerified(result === 'alternative_recorded');
    } catch {
      setMessage(text('Could not confirm the review. Check the upload again before recording another confirmation.', 'تعذر تأكيد المراجعة. تحقق من الرفع مجددًا قبل تسجيل تأكيد آخر.'));
    } finally { writing.current = false; setBusy(false); }
  }
  return <section className="my-2 space-y-2" dir={arabic ? 'rtl' : 'ltr'}>
    <button type="button" className="underline py-2" disabled={busy} onClick={() => submit('check_upload')}>{text('Check uploaded photo', 'التحقق من رفع الصورة')}</button>
    {!alternative ? <button type="button" className="underline py-2 mx-2" disabled={busy} onClick={() => setAlternative(true)}>
      {text('Record independent confirmation', 'تسجيل تأكيد مستقل')}</button> :
      <form className="space-y-2" onSubmit={event => { event.preventDefault(); void submit(source); }}>
        <p>{text('If the photo cannot be recovered, record who independently confirmed the handoff and the reference for that confirmation.', 'إذا تعذرت استعادة الصورة، سجّل الجهة التي أكدت التسليم بشكل مستقل ومرجع ذلك التأكيد.')}</p>
        <label className="block">{text('Confirmation source', 'مصدر التأكيد')}
          <select className="block" value={source} disabled={busy} onChange={e => setSource(e.target.value as PhotoReviewSource)}>
            <option value="customer_confirmation">{text('Customer', 'العميل')}</option>
            <option value="reception_confirmation">{text('Reception staff', 'موظف الاستقبال')}</option>
          </select>
        </label>
        <label className="block">{text('Case or desk record reference', 'مرجع البلاغ أو سجل الاستقبال')}
          <input className="block w-full" value={reference} onChange={e => setReference(e.target.value)} minLength={8} maxLength={160} required disabled={busy}/>
        </label>
        <button type="submit" className="underline py-2" disabled={busy || reference.trim().length < 8}>{text('Confirm and record evidence', 'تأكيد وتسجيل الإثبات')}</button>
        <button type="button" className="underline py-2 mx-2" disabled={busy} onClick={() => setAlternative(false)}>{text('Cancel', 'إلغاء')}</button>
      </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
