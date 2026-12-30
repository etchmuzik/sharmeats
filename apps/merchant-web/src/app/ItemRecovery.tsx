'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { needsItemRequestReadback, readItemRequestDraft, saveItemRequestDraft, setItemRequestReadback } from '@/lib/itemRequestReadback';
import { useMerchantLanguage } from './MerchantLanguage';
import type { MerchantOrder, OrderItemSnapshot } from '@/lib/types';

type Recovery = { id: string; order_id: string; status: string; line_index: number; mode: string; expires_at: string; replacement_line?: { name: string } | null };
type Candidate = { id: string; name: string; price_egp: number; is_available: boolean; restock_at?: string | null };
type Preview = {
  mode: 'replace' | 'cancel_reorder'; reason: 'can_replace' | 'cancel_requested' | 'different_price' | 'requires_new_checkout' | 'unavailable';
  order_id: string; line_index: number; previous_id: string | null; original_line: OrderItemSnapshot;
  replacement_id: string | null; replacement_line: { name: string } | null; order_total_egp: number;
};
const isHeld = (request: Recovery | null) => request?.status === 'pending' || request?.status === 'expired';
const button = 'min-h-11 rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';

export function ItemRecovery({ order, onHold }: { order: MerchantOrder; onHold: (active: boolean) => void }) {
  const { language, text } = useMerchantLanguage();
  const [draft] = useState(() => readItemRequestDraft(order.id));
  const [open, setOpen] = useState(() => !!draft || needsItemRequestReadback(order.id));
  const [previous, setPrevious] = useState<Recovery | null>(null);
  const [options, setOptions] = useState<Candidate[] | null>(null);
  const [menuFailed, setMenuFailed] = useState(false);
  const [line, setLine] = useState(draft?.line ?? 0);
  const [choice, setChoice] = useState(draft?.choice ?? '');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [changed, setChanged] = useState(false);
  const lock = useRef(false);
  const pendingRead = useRef(needsItemRequestReadback(order.id));
  const held = isHeld(previous);
  const visible = open || !!order.item_recovery_id || held;
  const editable = !held || previous?.status === 'expired';
  const item = order.items[line];
  const replacement = choice === 'cancel' ? null : choice;
  const previousId = previous?.id ?? null;
  const retry = () => setRefresh(value => value + 1);

  // A lane change can replace this component in the very same React batch.
  // Save the cook's edit before the replacement reads its initial state.
  function editDraft(nextLine: number, nextChoice: string) {
    if (!held) saveItemRequestDraft(order.id, { line: nextLine, choice: nextChoice });
    setLine(nextLine);
    setChoice(nextChoice);
    setChanged(false);
    setPreview(null);
    setOpen(true);
  }

  function closeDraft() {
    saveItemRequestDraft(order.id, null);
    setOpen(false);
  }

  // Reconcile later server and catalogue changes, including a confirmed send.
  const unsent = open && !held && (choice !== '' || !previous);
  useEffect(() => {
    saveItemRequestDraft(order.id, unsent ? { line, choice } : null);
  }, [order.id, unsent, line, choice]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    const sb = createSupabaseBrowserClient();
    Promise.resolve(sb.rpc('get_order_item_recovery', { p_order_id: order.id })).then(({data, error}) => {
      if (!active || lock.current) return;
      const current = data as Recovery | null;
      if (error || (current && current.order_id !== order.id) || (order.item_recovery_id && !current)) throw new Error('Cannot verify request');
      const waiting = isHeld(current);
      setPrevious(current);
      setFailed(false);
      pendingRead.current = false;
      setItemRequestReadback(order.id, waiting || !!order.item_recovery_id);
      onHold(waiting);
      if (waiting && current) { setLine(current.line_index); setOpen(true); }
    }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order.id, order.item_recovery_id, visible, refresh, onHold]);

  useEffect(() => {
    if (!visible || !editable || loading || failed || previous?.status === 'cancelled') return;
    let active = true;
    setOptions(null);
    setMenuFailed(false);
    const sb = createSupabaseBrowserClient();
    Promise.resolve(sb.from('menu_items').select('id,name,price_egp,is_available,restock_at')
      .eq('restaurant_id', order.restaurant_id).order('name')).then(({data, error}) => {
      if (!active) return;
      if (error) throw error;
      const rows = ((data ?? []) as Candidate[]).filter(row => row.is_available || (row.restock_at && Date.parse(row.restock_at) <= Date.now()));
      setOptions(rows); setMenuFailed(false);
      setChoice(current => current === 'cancel' || rows.some(option => option.id === current) ? current : '');
    }).catch(() => { if (active) { setOptions([]); setMenuFailed(true); setChoice(current => current === 'cancel' ? current : ''); } });
    return () => { active = false; };
  }, [order.restaurant_id, visible, editable, loading, failed, previous?.status, refresh]);

  useEffect(() => {
    if (!visible) return;
    const resume = () => { if (!document.hidden && !lock.current) setRefresh(value => value + 1); };
    const timer = setInterval(() => { if (held || failed || pendingRead.current) resume(); }, 20_000);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => { clearInterval(timer); window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume); };
  }, [visible, held, failed]);

  useEffect(() => {
    setPreview(null); setPreviewFailed(false);
    if (!visible || !editable || !choice || !item || failed || loading || previous?.status === 'cancelled') return;
    let active = true;
    const args = { p_order_id: order.id, p_line_index: line, p_expected_line: item, p_replacement_id: replacement };
    Promise.resolve(createSupabaseBrowserClient().rpc('preview_order_item_recovery', args)).then(({data, error}) => {
      if (!active) return;
      const checked = data as Preview | null;
      if (error || !checked || checked.order_id !== order.id || checked.line_index !== line ||
          checked.replacement_id !== replacement || checked.previous_id !== previousId) throw new Error('Could not verify preview');
      setPreview(checked);
    }).catch(() => { if (active) setPreviewFailed(true); });
    return () => { active = false; };
  }, [visible, editable, choice, item, failed, loading, previous?.status, order.id, line, replacement, previousId, refresh]);

  const canSend = !!preview && preview.order_id === order.id && preview.line_index === line && preview.previous_id === previousId &&
    preview.replacement_id === replacement && (replacement ? preview.mode === 'replace' && preview.reason === 'can_replace'
      : choice === 'cancel' && preview.mode === 'cancel_reorder' && preview.reason === 'cancel_requested');

  async function submit() {
    if (lock.current || !item || !canSend || failed || loading || !editable) return;
    lock.current = true; setSaving(true); setChanged(false);
    pendingRead.current = true; setItemRequestReadback(order.id, true); onHold(true);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('propose_reviewed_order_item_recovery', {
        p_order_id: order.id, p_line_index: line, p_expected_line: item, p_replacement_id: replacement,
        p_previous_id: previousId, p_expected_preview: preview,
      });
      if (error && ['RECOVERY_PREVIEW_CHANGED','REPLACEMENT_UNAVAILABLE','PROPOSAL_CHANGED','ORDER_LINE_CHANGED','ORDER_CHANGED'].includes(error.message)) {
        setPreview(null); setChoice(''); setChanged(true); retry(); return;
      }
      if (error || !data || data.order_id !== order.id || !data.id || data.mode !== preview?.mode) throw new Error('Unconfirmed request');
      pendingRead.current = false; setItemRequestReadback(order.id, isHeld(data) || !!order.item_recovery_id);
      setPrevious(data); onHold(isHeld(data)); setChoice(''); setOpen(true);
    } catch {
      pendingRead.current = true; onHold(true); setFailed(true); setPreview(null);
    } finally { lock.current = false; setSaving(false); }
  }

  if (!visible) return <button type="button" className={button} onClick={() => editDraft(0, '')}>{text('Item unavailable', 'صنف غير متوفر')}</button>;
  const deadline = previous && Date.parse(previous.expires_at);
  return <section className="my-2 space-y-2 rounded-xl border border-line p-3" data-testid="merchant-item-request">
    <h4 className="text-sm font-bold">{text('Unavailable item', 'صنف غير متوفر')}</h4>
    {failed ? <p role="alert">{text('Could not confirm the current request.', 'تعذّر تأكيد الطلب الحالي.')} <button className={button} onClick={retry}>{text('Refresh', 'تحديث')}</button></p> :
      loading ? <p role="status">{text('Checking the order…', 'جارٍ التحقق من الطلب…')}</p> : <>
        {changed && <p role="alert">{text('The order or menu changed. Review your choice again.', 'تغيّر الطلب أو القائمة. راجع اختيارك من جديد.')}</p>}
        {held && previous && <p role="status">{previous.status === 'expired' ? text('Decision overdue. The order remains on hold.', 'انتهت المهلة. ما زال الطلب معلقًا.') :
          text('Waiting for the customer. Preparation and pickup are on hold.', 'ننتظر قرار العميل. تم تعليق التحضير والاستلام.')}
          {previous.mode === 'replace' && previous.replacement_line?.name && <> · <bdi>{previous.replacement_line.name}</bdi></>}
          {previous.mode === 'cancel_reorder' && <> · {text('The customer can cancel the whole order.', 'يمكن للعميل إلغاء الطلب بالكامل.')}</>}
          {previous.status === 'pending' && typeof deadline === 'number' && Number.isFinite(deadline) && <><br/>{text('Respond by', 'مهلة الرد حتى')} <time dateTime={previous.expires_at}>{new Date(deadline).toLocaleTimeString(language === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' })}</time> {text('(Cairo time)', 'بتوقيت القاهرة')}</>}
        </p>}
        {previous?.status === 'approved' && <p role="status">{text('Customer approved the replacement', 'وافق العميل على البديل')} · <bdi>{previous.replacement_line?.name}</bdi></p>}
        {previous?.status === 'cancelled' && <p role="status">{text('The customer cancelled the order.', 'ألغى العميل الطلب.')}</p>}
        {previous?.status !== 'cancelled' && editable && <>
          <label className="block">{text('Unavailable line', 'الصنف غير المتوفر')}<select className="mt-1 block w-full p-2" disabled={held || saving} value={line} onChange={e => editDraft(Number(e.target.value), '')}>
            {order.items.map((row, i) => <option key={i} value={i}>{i + 1}. {row.quantity}× {row.name} {[...(row.modifierChoices ?? []).map(c => [c.modifierName, c.optionName].filter(Boolean).join(' · ')), row.notes].filter(Boolean).join(' · ')}</option>)}</select></label>
          {options === null && <p role="status">{text('Loading replacement dishes…', 'جارٍ تحميل الأطباق البديلة…')}</p>}
          {menuFailed && <p role="status">{text('The replacement menu is unavailable. You can still ask the customer to cancel.', 'قائمة البدائل غير متاحة. لا يزال بإمكانك طلب الإلغاء من العميل.')} <button className={button} disabled={saving} onClick={retry}>{text('Retry menu', 'أعد تحميل القائمة')}</button></p>}
          <label className="block">{text('Suggested replacement', 'البديل المقترح')}<select className="mt-1 block w-full p-2" disabled={saving} value={choice} onChange={e => editDraft(line, e.target.value)}>
            <option value="">{text('Choose a dish or request cancellation', 'اختر طبقًا أو اطلب الإلغاء')}</option>
            {options?.filter(o => o.id !== item?.itemId).map(o => <option key={o.id} value={o.id}>{o.name} · {o.price_egp} {text('EGP', 'ج.م.')}</option>)}
            <option value="cancel">{text('Ask the customer to cancel the whole order', 'اطلب من العميل إلغاء الطلب بالكامل')}</option>
          </select></label>
          {choice && <div aria-live="polite">
            {previewFailed ? <>{text('Could not verify this choice.', 'تعذّر التحقق من هذا الاختيار.')} <button className={button} onClick={retry}>{text('Retry', 'إعادة المحاولة')}</button></> :
              !preview ? text('Checking this choice…', 'جارٍ التحقق من الاختيار…') :
              preview.reason === 'can_replace' ? <>{text('Ask the customer to approve', 'اطلب موافقة العميل على')} <bdi>{preview.replacement_line?.name}</bdi> · {text('Order total', 'إجمالي الطلب')} {preview.order_total_egp.toLocaleString(language)} {text('EGP', 'ج.م.')}</> :
              preview.reason === 'cancel_requested' ? text('The customer decides whether to cancel the entire order.', 'العميل هو من يقرر إلغاء الطلب بالكامل.') :
              preview.reason === 'unavailable' ? text('This dish is unavailable. Choose another dish or request cancellation.', 'هذا الطبق غير متوفر. اختر طبقًا آخر أو اطلب الإلغاء.') :
              preview.reason === 'different_price' ? text('This dish changes the price and needs a new checkout. Choose another dish or request cancellation.', 'هذا الطبق يغيّر السعر ويتطلب طلبًا جديدًا. اختر طبقًا آخر أو اطلب الإلغاء.') :
              text('This change needs a new checkout. Choose another dish or request cancellation.', 'هذا التغيير يتطلب طلبًا جديدًا. اختر طبقًا آخر أو اطلب الإلغاء.')}
          </div>}
          <button className={button} disabled={saving || !canSend} onClick={submit}>{text('Send to customer', 'إرسال للعميل')}</button>
        </>}
      </>}
    {!failed && !held && !order.item_recovery_id && <button className={button} disabled={saving} onClick={closeDraft}>{text('Close', 'إغلاق')}</button>}
  </section>;
}
