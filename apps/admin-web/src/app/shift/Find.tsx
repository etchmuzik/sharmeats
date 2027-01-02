import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { OrderHistory } from '../OrderHistory';
import { destination, terminal, stamp, type SearchHit, type Subject } from './model';
import { Pager } from './Modal';

export function Find({ admin, follow, close }: {
  admin: boolean; follow: (item: Subject) => void; close: () => void;
}) {
  const { arabic, label: t } = useOpsLanguage();
  const [term, setTerm] = useState('');
  const [kind, setKind] = useState('all');
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const text = term.trim();
  const key = JSON.stringify([text, kind, page, retry]);
  const [result, setResult] = useState<{ key: string; rows: SearchHit[] | null }>();
  const options = { all: t('All','الكل'), order: t('Orders','الطلبات'), restaurant: t('Restaurants','المطاعم'), rider: t('Riders','السائقون') };
  useEffect(() => {
    if (text.length < 2) return;
    const controller = new AbortController();
    let active = true;
    const start = setTimeout(async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('ops_find', {
          p_term: text, p_kind: kind, p_page: page,
        }).abortSignal(controller.signal);
        if (error || !Array.isArray(data)) throw new Error('Search unavailable');
        if (active) setResult({ key, rows: data });
      } catch { if (active) setResult({ key, rows: null }); }
    }, 240);
    const limit = setTimeout(() => controller.abort(), 12000);
    return () => { active = false; clearTimeout(start); clearTimeout(limit); controller.abort(); };
  }, [text, kind, page, key]);
  const rows = result?.key === key ? result.rows : undefined;
  return <>
    <div className="shift-query">
      <input type="search" autoFocus maxLength={96} aria-label={t('Search records','بحث في السجلات')}
        placeholder={t('Order code, name or ID','رقم الطلب أو الاسم أو المعرّف')}
        value={term} onChange={e => { setTerm(e.target.value); setPage(0); }} />
      <select value={kind} aria-label={t('Record type','نوع السجل')} onChange={e => { setKind(e.target.value); setPage(0); }}>
        {Object.entries(options).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>
    {text.length < 2 ? <p>{t('Enter at least two characters. Search includes completed and cancelled orders.', 'اكتب حرفين على الأقل. يشمل البحث الطلبات المكتملة والملغاة.')}</p>
    : rows === undefined ? <p role="status">{t('Searching…','جارٍ البحث…')}</p>
    : rows === null ? <p role="alert">{t('Search unavailable.','تعذّر البحث.')} <button onClick={() => setRetry(n => n+1)}>{t('Retry','أعد المحاولة')}</button></p>
    : <>
      {!rows.length && <p role="status">{t('No results for this search.','لا توجد نتائج لهذا البحث.')}</p>}
      {rows.slice(0,12).map(hit => {
        const url = destination(hit, admin);
        const closed = hit.kind === 'order' && terminal(hit.state);
        return <article key={hit.kind+hit.id}>
          <small>{options[hit.kind as keyof typeof options]} · <bdi>{hit.subtitle}</bdi> {hit.state?.replaceAll('_',' ')}</small>
          <h3><bdi>{hit.title}</bdi></h3>
          {hit.placed_at && <small>{stamp(hit.placed_at,arabic)} · {t('Cairo','القاهرة')}</small>}
          <div className="shift-actions">
            {url && !closed && <a href={url} onClick={close}>{t('Open record','فتح السجل')}</a>}
            {(admin || hit.kind!=='restaurant') && <button onClick={() => follow(hit)}>{t('Hand over','تسليم للوردية')}</button>}
          </div>
          {hit.kind === 'order' && <OrderHistory id={hit.id} code={hit.title} />}
        </article>;
      })}
      <Pager page={page} more={rows.length>12} go={setPage} />
    </>}
  </>;
}
