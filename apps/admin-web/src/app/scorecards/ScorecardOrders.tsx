import { useEffect, useState } from 'react';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { Modal, Pager } from '../shift/Modal';
import { stamp, terminal } from '../shift/model';
import { OrderHistory } from '../OrderHistory';

export type Drilldown = { id: string; name: string; metric: string };
type Order = { id: string; code: string; stage: string; placed_at: string; promised_at: string | null; arrival: string | null; food_rating: number | null };

export function ScorecardOrders({ restaurant, days, close }: { restaurant: Drilldown; days: number; close: () => void }) {
  const { arabic, label: t } = useOpsLanguage();
  const [metric, setMetric] = useState(restaurant.metric);
  const [page, go] = useState(0);
  const [retry, refresh] = useState(0);
  const [result, setResult] = useState<{ key:string; rows: Order[] | null }>();
  const key = JSON.stringify([restaurant.id,days,metric,page,retry]);
  useEffect(()=>{
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(()=>controller.abort(),12000);
    void (async()=>{
      try {
        const { data,error } = await createSupabaseBrowserClient().rpc('ops_scorecard_orders',{
          p_restaurant_id:restaurant.id, p_days:days, p_metric:metric, p_page:page,
        }).abortSignal(controller.signal);
        if (active) setResult({ key,rows: !error && Array.isArray(data) ? data : null });
      } catch { if (active) setResult({ key,rows:null }); }
      finally { clearTimeout(timeout); }
    })();
    return ()=>{ active=false; controller.abort(); clearTimeout(timeout); };
  },[restaurant.id,days,metric,page,key]);
  const rows = key===result?.key ? result.rows : undefined;
  const filters = { all:t('All orders','كل الطلبات'), rejected:t('Rejected','مرفوض'), cancelled:t('Cancelled','ملغى'),
    late:t('Delivered late','تسليم متأخر'), rating:t('Food rating below 4','تقييم الطعام أقل من ٤') };
  return <Modal title={restaurant.name} close={close}>
    <p>{days} {t('days · Cairo time','يومًا · بتوقيت القاهرة')}</p>
    <select aria-label={t('Order filter','تصفية الطلبات')} value={metric} onChange={e=>{setMetric(e.target.value);go(0);}}>
      {Object.entries(filters).map(([k,v])=><option key={k} value={k}>{v}</option>)}
    </select>
    {rows===undefined ? <p role="status">{t('Loading orders…','جارٍ تحميل الطلبات…')}</p>
      : !rows ? <p role="alert">{t('Orders unavailable.','الطلبات غير متاحة.')} <button onClick={()=>refresh(n=>n+1)}>{t('Retry','أعد المحاولة')}</button></p>
      : <>
        {!rows.length && <p>{t('No matching orders.','لا توجد طلبات مطابقة.')}</p>}
        {rows.slice(0,12).map(order=><article key={order.id}>
          <h3><bdi>{order.code}</bdi> · {order.stage.replaceAll('_',' ')}</h3>
          <small>{stamp(order.placed_at,arabic)}</small>
          {order.promised_at && <p>{t('Promised','الموعد الموعود')} · {stamp(order.promised_at,arabic)}</p>}
          {order.arrival && <p>{t('Delivered','تم التوصيل')} · {stamp(order.arrival,arabic)}</p>}
          {order.food_rating!=null && <p>{t('Food rating','تقييم الطعام')} · {order.food_rating} / 5</p>}
          {!terminal(order.stage) && <div className="shift-actions"><a href={'/#order-'+order.id}>{t('Open dispatch','فتح التوزيع')}</a></div>}
          <OrderHistory id={order.id} code={order.code} />
        </article>)}
        <Pager page={page} more={rows.length>12} go={go} />
      </>}
  </Modal>;
}
