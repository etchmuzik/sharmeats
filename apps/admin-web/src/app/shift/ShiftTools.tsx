'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { Find } from './Find';
import { Handover } from './Handover';
import { Modal } from './Modal';
import { stamp, validSummary, type Lane, type Subject, type Summary } from './model';

type View = { kind: 'find' } | { kind: 'tasks'; initial?: Subject };

export function ShiftTools({ actor, admin, home }: { actor: string; admin: boolean; home: boolean }) {
  const { arabic, label: t } = useOpsLanguage();
  const [view, open] = useState<View>();
  const saving = useRef(false);
  const [report, setReport] = useState<Summary | null>();
  const [lane, setLane] = useState<Lane>();
  const [revision, refresh] = useState(0);
  const close = () => { if (!saving.current) open(undefined); };
  const find = () => open({ kind: 'find' });
  const follow = (initial?: Subject) => open({ kind: 'tasks', initial });
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        find();
      }
    }
    function task(e: Event) {
      if (!saving.current) follow((e as CustomEvent<Subject>).detail);
    }
    window.addEventListener('keydown', shortcut);
    window.addEventListener('sharmeats:handover', task);
    return () => {
      window.removeEventListener('keydown', shortcut);
      window.removeEventListener('sharmeats:handover', task);
    };
  }, []);
  useEffect(() => {
    if (!home) return;
    let active = true;
    let current: AbortController | undefined;
    async function read() {
      if (document.hidden || current) return;
      const controller = current = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('ops_shift_attention').abortSignal(controller.signal);
        if (active) setReport(!error && validSummary(data,admin) ? data : null);
      } catch { if (active) setReport(null); }
      finally { clearTimeout(timer); current = undefined; }
    }
    void read();
    const poll = setInterval(read,60000);
    document.addEventListener('visibilitychange',read);
    window.addEventListener('online',read);
    return () => {
      active = false;
      current?.abort();
      clearInterval(poll);
      document.removeEventListener('visibilitychange',read);
      window.removeEventListener('online',read);
    };
  }, [admin, home, revision]);
  const titles = {
    urgent: t('Urgent orders','طلبات عاجلة'), delayed: t('Delayed riders','سائقون متأخرون'),
    alerts: t('Offer alerts','تنبيهات العروض'), support: t('Awaiting reply','بانتظار الرد'),
    approvals: t('Pending approvals','بانتظار الموافقة'),
  };
  const lanes: Lane[] = ['urgent','delayed','alerts'];
  if (admin) lanes.push('support','approvals');
  const details = lane && report?.[lane];
  return <section className="shift-tools" lang={arabic ? 'ar' : 'en'} dir={arabic ? 'rtl' : 'ltr'} aria-label={t('Shift tools','أدوات الوردية')}>
    <div className="shift-bar">
      <button onClick={find} aria-keyshortcuts="Control+k Meta+k">{t('Search all','بحث شامل')} <kbd>Ctrl K</kbd></button>
      <button onClick={() => follow()}>{t('Shift handover','تسليم الوردية')}</button>
    </div>
    {home && <>
      <header><h2>{t('Needs attention','يحتاج متابعة')}</h2>
        {report && <small>{stamp(report.checked_at,arabic)} · {t('Cairo','القاهرة')}</small>}
        <button onClick={()=>refresh(n=>n+1)}>{report === null ? t('Retry','أعد المحاولة') : t('Refresh counts','تحديث الأعداد')}</button>
      </header>
      {report === undefined ? <p role="status">{t('Checking queues…','جارٍ فحص القوائم…')}</p>
        : report === null ? <p role="alert">{t('Queue counts unavailable. Check the individual queues.', 'الأعداد غير متاحة. راجع كل قائمة على حدة.')}</p>
        : <div className="shift-lanes">{lanes.map(key=>{
          const item = report[key]!;
          const content = <><strong className={item.count ? 'shift-late' : ''}>{item.count}</strong><span>{titles[key]}</span></>;
          return key === 'support' || key === 'approvals'
            ? <Link key={key} href={key==='support'?'/support/':'/onboarding/'}>{content}</Link>
            : <button key={key} aria-expanded={lane===key} onClick={()=>setLane(lane===key ? undefined : key)}>{content}</button>;
        })}</div>}
      {lane && details?.items && <div className="shift-tickets">
        <p>{titles[lane]} · {details.items.length ? t('Up to eight orders shown. Times in Cairo.', 'تُعرض ثمانية طلبات كحد أقصى. التوقيت بتوقيت القاهرة.') : t('No orders here.', 'لا توجد طلبات هنا.')}</p>
        {details.items.map(item => <div className="shift-actions" key={item.id}>
          <a href={'#order-'+item.id}><bdi>{item.code}</bdi> · <bdi>{item.title}</bdi></a>
          {item.since_time && <small>{stamp(item.since_time,arabic)}</small>}
          <button onClick={()=>follow({ kind:'order',id:item.id,title:item.code })}>{t('Hand over','تسليم للوردية')}</button>
        </div>)}
      </div>}
    </>}
    {view && <Modal title={view.kind==='find' ? t('Universal search','بحث شامل') : t('Shift handover','تسليم الوردية')} close={close}>
      {view.kind==='find' ? <Find admin={admin} follow={follow} close={close} /> :
        <Handover admin={admin} actor={actor} initial={view.initial} close={close} find={find}
          changed={()=>refresh(n=>n+1)} pending={busy=>{saving.current=busy;}} />}
    </Modal>}
  </section>;
}
