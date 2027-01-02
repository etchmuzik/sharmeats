'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { Icon } from '../Icon';
import { branchName, cancelled, confirmed, nextAction, receipt, terminal, type Action, type Branch, type Desk, type Ticket } from './desk';

const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-white px-4 py-2 text-sm font-bold hover:bg-bg disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-sea px-4 py-2 text-sm font-bold text-white hover:bg-ink disabled:opacity-50';
const field = 'mt-1 min-h-11 w-full rounded-lg border border-line bg-white px-3 text-base font-normal';
const cairo = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' });
const clock = (at: string) => cairo.format(new Date(at));
const money = (value: number) => value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' EGP';
type Control = { busy: boolean; act: (action: Action) => void };

export default function PurchaseDesk() {
  const router = useRouter();
  const { arabic, label: t } = useOpsLanguage();
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [desk, setDesk] = useState<Desk | null>(null);
  const [linked, setLinked] = useState('');
  useEffect(() => {
    const sync = () => setLinked(window.location.hash.startsWith('#order-') ? window.location.hash.slice(7) : '');
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  // Focus once when the requested ticket appears. Periodic desk reads should
  // never move focus out of an operator's receipt field.
  const targetId = linked && desk?.orders.some(o => o.id === linked) ? 'order-' + linked : '';
  useEffect(() => {
    if (!targetId) return;
    const target = document.getElementById(targetId);
    const details = target?.closest('details');
    if (details) details.open = true;
    target?.focus();
    target?.scrollIntoView?.({ block: 'start' });
  }, [targetId]);
  const [checked, setChecked] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const writing = useRef(false);
  const generation = useRef(0);
  const invalidateReads = useCallback(() => { generation.current++; }, []);

  const refresh = useCallback(async (): Promise<Desk | null> => {
    const request = ++generation.current;
    const db = createSupabaseBrowserClient();
    try {
      const session = await db.auth.getSession();
      if (request !== generation.current) return null;
      if (session.error) throw session.error;
      if (!session.data.session) { setDesk(null); setPhase('checking'); router.replace('/login'); return null; }
      const [me, assurance] = await Promise.all([
        db.from('users').select('role, display_name').eq('id', session.data.session.user.id).single(),
        db.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (request !== generation.current) return null;
      const access = resolveAdminOnlyAccess(me);
      if (access.state === 'error' || assurance.error) throw new Error('Access unavailable');
      if (access.state !== 'allowed') { setDesk(null); setPhase('denied'); return null; }
      const gate = mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: true });
      const redirect = mfaRouteRedirect('/purchase-desk', 'admin', gate);
      if (redirect) { setDesk(null); setPhase('checking'); router.replace(redirect); return null; }
      const { data, error } = await db.rpc('independent_purchase_desk');
      if (request !== generation.current) return null;
      if (error || !Array.isArray(data?.branches) || !Array.isArray(data?.orders)) throw new Error('No desk');
      setDesk(data);
      setChecked(new Date().toISOString());
      setPhase('ready');
      return data;
    } catch {
      if (request === generation.current) { setDesk(null); setPhase('error'); }
      return null;
    }
  }, [router]);

  useEffect(() => {
    const check = () => { if (!writing.current && document.visibilityState !== 'hidden') void refresh(); };
    void refresh();
    const timer = setInterval(check, 15_000);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      invalidateReads();
      clearInterval(timer);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [invalidateReads, refresh]);

  async function act(action: Action) {
    if (writing.current) return;
    writing.current = true;
    invalidateReads();
    setBusy(true);
    setNotice(null);
    const db = createSupabaseBrowserClient();
    let failure: unknown;
    try {
      const result = action.kind === 'shift'
        ? await db.rpc('set_purchase_shift', { p_restaurant_id: action.id, p_open: action.open })
        : await db.rpc('advance_purchase', {
          p_order_id: action.id, p_action: action.kind,
          ...(action.kind === 'purchase' || action.kind === 'reconcile' ? { p_cost_egp: action.cost, p_receipt_ref: action.reference } : {}),
        });
      failure = result.error;
    } catch (error) { failure = error; }
    const updated = await refresh();
    const ok = !!updated && confirmed(updated, action);
    setNotice({ ok, text: ok
      ? action.kind === 'reconcile'
        ? t('Expense recorded. The order remains closed.', 'تم تسجيل المصروف. يظل الطلب مغلقًا.')
        : t('Change verified on the desk.', 'تم التحقق من التغيير في المكتب.')
      : safeDisplayError(failure, {
        fallback: t('Change unconfirmed. Check this ticket before retrying. Never buy twice.', 'لم يتم تأكيد التغيير. راجع الطلب قبل المحاولة مجددًا. لا تشترِ مرتين.'),
        known: {
          'A verified rider must be available': t('A verified rider must be available near this branch.', 'يلزم توفر سائق معتمد بالقرب من الفرع.'),
          'Order was already claimed': t('Another operator claimed this order. Do not buy it.', 'استلم موظف آخر هذا الطلب. لا تشترِه.'),
          'Receipt already recorded': t('A receipt is already on file. Check it before proceeding.', 'يوجد إيصال مسجل بالفعل. راجعه قبل المتابعة.'),
          'Check listing visibility': t('Verify the listing and available menu prices before opening.', 'تحقق من ظهور الفرع وأسعار القائمة المتاحة قبل الفتح.'),
          'Order is cancelled': t('Order cancelled. If you already paid, keep the receipt and reconcile with operations.', 'تم إلغاء الطلب. إذا دفعت بالفعل، احتفظ بالإيصال وراجعه مع فريق التشغيل.'),
          'Order is no longer pending': t('The order changed. Check the latest status before buying.', 'تغيّرت حالة الطلب. تحقق من آخر تحديث قبل الشراء.'),
          'Check the receipt amount': t('Check the receipt amount and branch reference.', 'راجع قيمة الإيصال ومرجع الفرع.'),
          'Record the receipt before pickup': t('Record the receipt before marking ready.', 'سجّل الإيصال قبل تأكيد الجاهزية.'),
          MFA_REQUIRED: t('Sign in again with your authenticator code.', 'سجّل الدخول مجددًا برمز المصادقة.'),
        },
      }) });
    writing.current = false;
    setBusy(false);
  }

  if (phase === 'checking') return <p className="p-6">{t('Checking admin access…', 'جارٍ التحقق من صلاحيات الإدارة…')}</p>;
  if (phase === 'denied') return <p className="p-6" role="alert">{t('Only administrators can access the purchase desk.', 'مكتب المشتريات متاح للمسؤولين فقط.')}</p>;
  if (!desk) return <main className="space-y-3 p-6">
    <p role="alert">{t('Could not verify the current desk. Check the order before any purchase or retry.', 'تعذّر التحقق من حالة المكتب. راجع الطلب قبل أي شراء أو محاولة أخرى.')}</p>
    <button className={button} onClick={() => void refresh()} disabled={busy}>{t('Retry', 'إعادة المحاولة')}</button>
  </main>;

  const active = desk.orders.filter(o => !terminal(o));
  const review = desk.orders.filter(o => cancelled(o) && (o.purchased_at || o.cost_egp || o.claimed_at));
  const history = desk.orders.filter(o => terminal(o) && !review.includes(o));
  const tickets = (list: Ticket[]) => list.map(order => <Order key={order.id} order={order}
    branch={desk.branches.find(b => b.id === order.restaurant_id)} busy={busy} act={act} />);

  return <main className="mx-auto max-w-6xl space-y-6 p-4 text-ink sm:p-7" dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'}>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-3xl font-extrabold">{t('Purchase desk', 'مكتب المشتريات')}</h1>
        <p className="mt-1 text-sm text-ink2">{t('Checked', 'آخر تحديث')} {clock(checked)} · {t('Cairo time · Refreshes every 15 seconds', 'بتوقيت القاهرة · يتحدث كل ١٥ ثانية')}</p>
      </div>
      <button className={button} disabled={busy} onClick={() => void refresh()}>{t('Refresh', 'تحديث')}</button>
    </header>
    {linked && !targetId && <p role="status" className="rounded-lg border border-line p-3">
      {t('This purchase is no longer on the desk.', 'لم يعد طلب الشراء هذا متاحًا في المكتب.')}
    </p>}
    <section aria-labelledby="shifts" className="space-y-3">
      <h2 id="shifts" className="text-xl font-bold">{t('Staffed shifts', 'ورديات العمل')}</h2>
      <p className="text-sm text-ink2">{t('Before opening, check the pickup pin, menu availability and pricing. Stay on duty for the full two hours or close early.', 'قبل الفتح تحقق من موقع الاستلام وتوافر الأصناف وأسعارها. ابقَ في الوردية لمدة ساعتين أو أغلق مبكرًا.')}</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {desk.branches.map(branch => <Shift key={branch.id} branch={branch} busy={busy} act={act} />)}
        {!desk.branches.length && <p>{t('No branches configured.', 'لم يتم إعداد أي فروع.')}</p>}
      </div>
    </section>
    {notice && <p className={'rounded-lg p-3 font-semibold ' + (notice.ok ? 'bg-greensoft text-green' : 'bg-redsoft text-ink')} role={notice.ok ? 'status' : 'alert'}>{notice.text}</p>}
    <section aria-labelledby="active" className="space-y-3">
      <h2 id="active" className="text-xl font-bold">{t('Active orders', 'الطلبات الحالية')} · {active.length}</h2>
      {active.length > 0 && <div className="rounded-xl bg-ink p-4 text-sm text-white">
        <p className="font-bold">{t('Claim before buying. Use Sharm Eats funds only. Drivers must never pay or collect extra cash.', 'استلم الطلب قبل الشراء. استخدم أموال شرم إيتس فقط. لا يدفع السائق من ماله ولا يحصل مبالغ إضافية.')}</p>
        <p className="mt-1">{t('Prices include a 10% Sharm Eats markup, rounded to the nearest pound. Record actual amount paid to the branch.', 'الأسعار تشمل زيادة ١٠٪ لشرم إيتس مع التقريب لأقرب جنيه. سجّل المبلغ الفعلي المدفوع للفرع.')}</p>
      </div>}
      {active.length ? tickets(active) : <p className="rounded-xl border border-line p-5 text-center text-ink2">{t('No active orders.', 'لا توجد طلبات حالية.')}</p>}
    </section>
    {review.length > 0 && <section aria-labelledby="review" className="space-y-3">
      <h2 id="review" className="text-xl font-bold text-accent">{t('Cancelled or rejected after claim · Last 24 hours', 'أُلغي أو رُفض بعد الاستلام · آخر ٢٤ ساعة')} · {review.length}</h2>
      <p>{t('Check for any payment made before cancellation. Keep receipts and reconcile branch spend with operations.', 'تحقق من أي دفعة تمت قبل الإلغاء. احتفظ بالإيصالات وراجع مصروفات الفرع مع فريق التشغيل.')}</p>
      {tickets(review)}
    </section>}
    {history.length > 0 && <details className="space-y-3">
      <summary className="cursor-pointer py-2 font-bold">{t('Other completed or cancelled orders · Last 24 hours', 'الطلبات الأخرى المكتملة أو الملغاة · آخر ٢٤ ساعة')} · {history.length}</summary>
      {tickets(history)}
    </details>}
  </main>;
}

function Shift({ branch: b, busy, act }: Control & { branch: Branch }) {
  const { label: t } = useOpsLanguage();
  const name = branchName(b);
  const staffed = !!b.staffed_until && Date.parse(b.staffed_until) > Date.now();
  const open = b.open && staffed;
  function change() {
    if (!b.open && !window.confirm(name + '\n' + b.address + '\n' + t(
      'I checked the pickup pin, available menu and prices. Open for orders for two hours?',
      'تحققت من موقع الاستلام وتوافر الأصناف والأسعار. فتح الطلبات لساعتين؟'))) return;
    act({ kind: 'shift', id: b.id, open: !b.open });
  }
  return <article className="flex flex-col gap-2 rounded-xl border border-line bg-white p-4 text-sm">
    <p className={'flex items-center gap-2 font-bold ' + (open ? 'text-green' : 'text-ink3')}><Icon name="clock" size={16} />
      {open ? t('Open until', 'مفتوح حتى') + ' ' + clock(b.staffed_until!) : t('Closed', 'مغلق')}</p>
    <h3 className="text-base font-bold" dir="auto">{name}</h3>
    <p className="flex-1 break-words text-ink2" dir="auto">{b.address}</p>
    <p>{b.items} {t('items', 'صنف')} · {b.driver_available ? t('Rider available', 'سائق متاح') : t('No eligible rider nearby', 'لا يوجد سائق مؤهل قريب')}</p>
    <button className={b.open ? button : primary} onClick={change} disabled={busy || (!b.open && (!b.driver_available || !b.items))}>
      {b.open ? t('Close now', 'أغلق الآن') : t('Open for 2 hours', 'افتح لساعتين')}
    </button>
    {!b.open && staffed && <button className={button} disabled={busy} onClick={() => act({ kind: 'shift', id: b.id, open: false })}>
      {t('End remaining shift', 'إنهاء الوردية المتبقية')}
    </button>}
  </article>;
}

const stages: Record<string, [string, string]> = {
  placed: ['Awaiting claim', 'بانتظار الاستلام'], accepted: ['Claimed', 'تم الاستلام'],
  preparing: ['Preparing', 'قيد التحضير'], ready: ['Ready for rider', 'جاهز للسائق'],
  picked_up: ['Picked up', 'استلمه السائق'], out_for_delivery: ['Out for delivery', 'في الطريق'],
  delivered: ['Delivered', 'تم التوصيل'], cancelled: ['Cancelled', 'ملغى'], rejected: ['Rejected', 'مرفوض'],
};

function Order({ order: o, branch, busy, act }: Control & { order: Ticket; branch?: Branch }) {
  const { label: t } = useOpsLanguage();
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  const purchase = receipt(amount, reference);
  const next = branch ? nextAction(o) : null;
  const reconcile = next === 'reconcile';
  const canRecord = !busy && !!purchase && (!reconcile || alreadyPaid);
  const name = branch ? branchName(branch) : o.restaurant_name;
  const identity = '#' + o.short_code + ' · ' + name;
  const action = (kind: 'claim' | 'ready') => {
    const prompt = kind === 'claim'
      ? t('Accept and claim this order? Wait for confirmation before buying.', 'هل تقبل هذا الطلب وتستلمه؟ انتظر التأكيد قبل الشراء.')
      : t('Is the complete order physically ready at this branch for the rider?', 'هل الطلب بالكامل جاهز فعليًا في هذا الفرع ليستلمه السائق؟');
    if (window.confirm(identity + '\n' + prompt)) act({ kind, id: o.id });
  };
  return <article id={`order-${o.id}`} tabIndex={-1} className="scroll-mt-24 overflow-hidden rounded-xl border border-line bg-white target:border-sea" aria-label={identity}>
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
      <div>
        <h3 className="font-bold"><bdi>#{o.short_code}</bdi> · <bdi>{name}</bdi></h3>
        <p className="text-sm text-ink2">{clock(o.placed_at)} · <bdi>{branch?.address}</bdi></p>
      </div>
      <span className="rounded-lg bg-bg px-3 py-2 text-sm font-semibold">{stages[o.status] ? t(...stages[o.status]) : o.status}
        {o.claimed_at && !terminal(o) && (o.mine ? t(' · Yours', ' · لك') : t(' · Another operator', ' · موظف آخر'))}</span>
    </header>
    <div className="grid gap-4 p-4 text-sm md:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <ul className="space-y-2">
          {o.items.map((item, index) => <li key={index} className="break-words">
            <div className="flex items-start justify-between gap-2">
              <strong>{item.quantity} × <bdi>{item.name}</bdi></strong>
              {typeof item.lineTotalEgp === 'number' && <bdi className="shrink-0">{money(item.lineTotalEgp)}</bdi>}
            </div>
            {item.modifierChoices?.map((m, i) => <p key={i} dir="auto" className="text-ink2">{[m.modifierName, m.optionName].filter(Boolean).join(' · ')}</p>)}
            {item.notes && <p className="font-medium text-accent" dir="auto">{item.notes}</p>}
          </li>)}
        </ul>
        {o.kitchen_notes && <p className="rounded-lg bg-bg p-2 font-medium" dir="auto">{o.kitchen_notes}</p>}
        <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-2">
          <span>{t('Food subtotal', 'إجمالي الطعام')} <bdi>{money(o.subtotal_egp)}</bdi></span>
          <strong>{t('Order total', 'إجمالي الطلب')} <bdi>{money(o.total_egp)}</bdi></strong>
        </div>
      </div>
      <div className="min-w-0 space-y-3">
        {o.cost_egp !== null && <div className="space-y-1 rounded-lg bg-bg p-3">
          <p className="font-bold">{t('Paid to branch', 'المدفوع للفرع')} <bdi>{money(o.cost_egp)}</bdi></p>
          <p className="break-all">{t('Branch reference', 'مرجع الفرع')} <bdi>{o.receipt_ref}</bdi></p>
          {!cancelled(o) && <p>{t('Food subtotal less branch cost', 'إجمالي الطعام بعد خصم تكلفة الفرع')} <bdi>{money(o.subtotal_egp - o.cost_egp)}</bdi></p>}
        </div>}
        {next === 'claim' && (branch?.driver_available
          ? <button className={primary} disabled={busy} onClick={() => action('claim')}>{t('Accept and claim', 'قبول واستلام')}</button>
          : <p>{t('Wait for an eligible rider before claiming. Do not purchase yet.', 'انتظر توفر سائق مؤهل قبل استلام الطلب. لا تشترِ الآن.')}</p>)}
        {cancelled(o) && o.claimed_at && !o.purchased_at && <p className="font-bold text-accent">{t('No receipt recorded. Check whether the branch was paid.', 'لا يوجد إيصال مسجّل. تحقق من دفع مستحقات الفرع.')}</p>}
        {(next === 'purchase' || next === 'reconcile') && <form className="space-y-3" onSubmit={e => {
          e.preventDefault();
          if (!canRecord || !purchase) return;
          const prompt = reconcile
            ? t('Log this prior expense and leave the order closed?', 'تسجيل هذا المصروف السابق مع إبقاء الطلب مغلقًا؟')
            : t('Record the company payment?', 'تسجيل دفعة الشركة؟');
          if (window.confirm(identity + '\n' + prompt + '\n' + money(purchase.cost) + ' · ' + purchase.reference)) {
            act({ kind: next, id: o.id, ...purchase });
          }
        }}>
          {reconcile
            ? <p className="rounded-lg bg-redsoft p-3 font-bold">{t('Order closed. Do not buy or pay now. Log only an expense already incurred. This will not reopen the order.', 'الطلب مغلق. لا تشترِ ولا تدفع الآن. سجّل فقط مبلغًا دُفع بالفعل. سيظل الطلب مغلقًا.')}</p>
            : <p className="font-bold text-green">{t('You claimed this order. Buy once at this branch with company funds.', 'استلمت الطلب. اشترِ مرة واحدة من هذا الفرع بأموال الشركة.')}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="font-semibold">{t('Receipt amount (EGP)', 'قيمة الإيصال بالجنيه')}
              <input className={field} inputMode="decimal" dir="ltr" required value={amount} disabled={busy} autoComplete="off" onChange={e => { setAmount(e.target.value); setAlreadyPaid(false); }} />
            </label>
            <label className="font-semibold">{t('Branch order reference', 'رقم طلب الفرع')}
              <input className={field} required dir="auto" value={reference} disabled={busy} autoComplete="off" onChange={e => { setReference(e.target.value); setAlreadyPaid(false); }} />
            </label>
          </div>
          {!purchase && (amount || reference) && <p className="text-ink2">{t('Enter 0.01 to 999,999.99 EGP with up to two decimal places and a 1–80 character reference.', 'أدخل مبلغًا من ٠٫٠١ إلى ٩٩٩٬٩٩٩٫٩٩ جنيه بخانتين عشريتين كحد أقصى ومرجعًا من حرف إلى ٨٠ حرفًا.')}</p>}
          {reconcile && <label className="flex items-start gap-2 font-semibold">
            <input type="checkbox" required checked={alreadyPaid} disabled={busy || !purchase} className="mt-0.5 size-4 shrink-0"
              onChange={e => setAlreadyPaid(e.target.checked)} />
            {t('I confirm Sharm Eats already paid this amount to the branch for this order.', 'أؤكد أن شرم إيتس دفعت هذا المبلغ بالفعل للفرع عن هذا الطلب.')}
          </label>}
          <button type="submit" className={reconcile ? button : primary} disabled={!canRecord}>
            {reconcile ? t('Record prior expense', 'تسجيل مصروف سابق') : t('Record purchase', 'تسجيل الشراء')}
          </button>
        </form>}
        {o.purchased_at && (o.status === 'preparing' || o.status === 'ready') && <p className="font-semibold text-ink2">
          {t('Use your usual dispatch contact to give the assigned rider only the branch pickup number. Keep the receipt and costs private.', 'استخدم وسيلة تواصل التوزيع المعتادة لإبلاغ السائق المعيّن برقم استلام الفرع فقط. حافظ على سرية الإيصال والتكاليف.')}
        </p>}
        {next === 'ready' && <button className={primary} disabled={busy} onClick={() => action('ready')}>{t('Mark ready for rider', 'تأكيد الجاهزية للسائق')}</button>}
        {o.claimed_at && !o.mine && !terminal(o) && <p>{t('Only the operator who claimed this order can record payment or mark it ready.', 'الموظف الذي استلم هذا الطلب فقط يمكنه تسجيل الدفع أو تأكيد جاهزيته.')}</p>}
        {!terminal(o) && <Link className="block py-2 font-semibold text-sea underline" href={'/#order-' + encodeURIComponent(o.id)}>
          {t('Open dispatch for assignment or cancellation', 'فتح لوحة التوزيع للتعيين أو الإلغاء')}
        </Link>}
      </div>
    </div>
  </article>;
}
