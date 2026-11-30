'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from './MerchantLanguage';
import type { MerchantOrder } from '@/lib/types';

type Recovery = { id: string; status: string; line_index: number; mode: string; expires_at: string; replacement_line?: { name: string } };
type Candidate = { id: string; name: string; price_egp: number };

export function ItemRecovery({ order, onHold }: { order: MerchantOrder; onHold: (active: boolean) => void }) {
  const { text } = useMerchantLanguage();
  const [open, setOpen] = useState(false);
  const [previous, setPrevious] = useState<Recovery | null>(null);
  const [options, setOptions] = useState<Candidate[]>([]);
  const [menuFailed, setMenuFailed] = useState(false);
  const [line, setLine] = useState(0);
  const [replacement, setReplacement] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const held = previous?.status === 'pending' || previous?.status === 'expired';
  const visible = open || !!order.item_recovery_id || held;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    const sb = createSupabaseBrowserClient();
    Promise.all([
      sb.rpc('get_order_item_recovery', { p_order_id: order.id }),
      Promise.resolve(sb.from('menu_items').select('id,name,price_egp').eq('restaurant_id', order.restaurant_id).eq('is_available', true).order('name'))
        .then(menu => menu.error ? null : menu.data, () => null),
    ]).then(([history, menu]) => {
      if (history.error) throw history.error;
      if (!active) return;
      const current = history.data as Recovery | null;
      setPrevious(current); setOptions(menu ?? []); setMenuFailed(menu === null); setFailed(false);
      setReplacement(selected => menu?.some(option => option.id === selected) ? selected : '');
      const waiting = current?.status === 'pending' || current?.status === 'expired';
      onHold(waiting);
      if (waiting) { setLine(current.line_index); setOpen(true); }
    }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order.id, order.restaurant_id, order.item_recovery_id, visible, refresh, onHold]);

  useEffect(() => {
    if (!visible || !held) return;
    const timer = setInterval(() => setRefresh(value => value + 1), 20_000);
    return () => clearInterval(timer);
  }, [visible, held]);

  async function submit() {
    if (lock.current || !order.items[line]) return;
    lock.current = true; setSaving(true); setFailed(false);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('propose_order_item_recovery', {
        p_order_id: order.id, p_line_index: line, p_expected_line: order.items[line],
        p_replacement_id: replacement || null, p_previous_id: previous?.id ?? null,
      });
      if (error || !data) throw error ?? new Error('No proposal');
      setPrevious(data); onHold(data.status === 'pending' || data.status === 'expired'); setReplacement('');
    } catch { onHold(true); setFailed(true); }
    finally { lock.current = false; setSaving(false); }
  }

  const button = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold';
  if (!visible) return <button type="button" className={button} onClick={() => setOpen(true)}>{text('Item unavailable', 'صنف غير متوفر')}</button>;
  return <section className="my-2 space-y-2 rounded-xl border border-line p-3">
    <h4 className="text-sm font-bold">{text('Unavailable item', 'صنف غير متوفر')}</h4>
    {failed ? <p role="alert">{text('Could not confirm the current request.', 'تعذّر تأكيد الطلب الحالي.')} <button className={button} onClick={() => setRefresh(v => v + 1)}>{text('Refresh', 'تحديث')}</button></p> :
      loading ? <p role="status">{text('Checking the order…', 'جارٍ التحقق من الطلب…')}</p> : <>
        {held && <p role="status">{previous.status === 'expired' ? text('Decision overdue. The order remains on hold.', 'انتهت المهلة. ما زال الطلب معلقًا.') :
          text('Waiting for the customer. Preparation and pickup are on hold.', 'ننتظر قرار العميل. تم تعليق التحضير والاستلام.')}
          {previous.replacement_line?.name && <> · <bdi>{previous.replacement_line.name}</bdi></>}</p>}
        {previous?.status === 'approved' && <p role="status">{text('Customer approved the replacement', 'وافق العميل على البديل')} · <bdi>{previous.replacement_line?.name}</bdi></p>}
        {previous?.status === 'cancelled' && <p role="status">{text('The customer cancelled the order.', 'ألغى العميل الطلب.')}</p>}
        {previous?.status !== 'cancelled' && (!held || previous.status === 'expired') && <>
          <label className="block">{text('Unavailable line', 'الصنف غير المتوفر')}<select className="mt-1 block w-full p-2" disabled={held || saving} value={line} onChange={e => { setLine(Number(e.target.value)); setReplacement(''); }}>
            {order.items.map((item, i) => <option key={i} value={i}>{i + 1}. {item.quantity}× {item.name} {[...(item.modifierChoices ?? []).map(choice => choice.optionName), item.notes].filter(Boolean).join(' · ')}</option>)}</select></label>
          {menuFailed && <p role="status">{text('The replacement menu is unavailable. You can still ask the customer to cancel.', 'قائمة البدائل غير متاحة. لا يزال بإمكانك طلب الإلغاء من العميل.')} <button className={button} disabled={saving} onClick={() => setRefresh(v => v + 1)}>{text('Retry menu', 'أعد تحميل القائمة')}</button></p>}
          <label className="block">{text('Suggested replacement', 'البديل المقترح')}<select className="mt-1 block w-full p-2" disabled={saving} value={replacement} onChange={e => setReplacement(e.target.value)}>
            <option value="">{text('No replacement · ask to cancel', 'لا يوجد بديل · طلب الإلغاء')}</option>
            {options.filter(o => o.id !== order.items[line]?.itemId).map(o => <option key={o.id} value={o.id}>{o.name} · {o.price_egp} {text('EGP', 'ج.م.')}</option>)}</select></label>
          <p className="text-xs text-ink2">{text('The customer has 10 minutes to review. Changes to price or customization require a new checkout.', 'لدى العميل ١٠ دقائق للمراجعة. تغيير السعر أو التخصيص يتطلب طلبًا جديدًا.')}</p>
          <button className={button} disabled={saving} onClick={submit}>{text('Send to customer', 'إرسال للعميل')}</button>
        </>}
      </>}
    {!failed && !held && !order.item_recovery_id && <button className={button} disabled={saving} onClick={() => setOpen(false)}>{text('Close', 'إغلاق')}</button>}
  </section>;
}
