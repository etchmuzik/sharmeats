'use client';

import { useMerchantLanguage } from './MerchantLanguage';
import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

interface Statement {
  id: string;
  period_start: string;
  period_end: string;
  order_count: number;
  gross_sales_egp: number;
  commission_egp: number;
  net_payable_egp: number;
  status: 'draft' | 'finalized' | 'paid';
  paid_reference: string | null;
  accounting_version: number | null;
  review_required: boolean | null;
  paid_amount_egp: number | null;
  driver_cod_sales_egp: number | null;
  self_cod_sales_egp: number | null;
}

type Phase = { state: 'loading' } | { state: 'ready'; statements: Statement[] } | { state: 'error' };


const STATUS_STYLE: Record<Statement['status'], string> = {
  paid: 'bg-green-100 text-green-700',
  finalized: 'bg-amber-100 text-amber-700',
  draft: 'bg-gray-100 text-gray-600',
};
const STATUS_LABEL: Record<Statement['status'], string> = {
  paid: 'Paid',
  finalized: 'Approved',
  draft: 'Pending',
};

export function StatementsCard({ restaurantId }: { restaurantId: string }) {
  const { text, language } = useMerchantLanguage();
  const money = (egp: number) => `${egp.toLocaleString(language)} ${text('EGP', 'ج.م.')}`;
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.from('restaurant_settlements')
        .select('id,period_start,period_end,order_count,gross_sales_egp,commission_egp,net_payable_egp,status,paid_reference,accounting_version,review_required,paid_amount_egp,driver_cod_sales_egp,self_cod_sales_egp')
        .eq('restaurant_id', restaurantId).order('period_start', { ascending: false }).limit(8);
      if (cancelled) return;
      if (error) {
        setPhase({ state: 'error' });
        return;
      }
      setPhase({ state: 'ready', statements: (data as Statement[]) ?? [] });
    })();
    return () => {
      cancelled = true;
    };
  }, [restaurantId]);

  if (phase.state === 'loading') {
    return <div className="h-24 animate-pulse rounded-2xl border border-line bg-white" />;
  }
  if (phase.state === 'error') {
    return <div role="status">{text('Weekly payouts could not be verified.', 'تعذّر التحقق من المستحقات الأسبوعية.')}</div>;
  }

  const { statements } = phase;

  return (
    <div className="rounded-2xl border border-line bg-white p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-bold text-ink2">{text('Weekly payouts', 'المستحقات الأسبوعية')}</h2>
        <span className="text-xs text-ink3">{text('Sunday payouts · Cairo time', 'الصرف كل أحد بتوقيت القاهرة')}</span>
      </div>
      {statements.length === 0 ? (
        <p className="text-sm text-ink3">
          {text('No statements yet. Your first weekly payout appears here after your orders are delivered.', 'لا توجد كشوف بعد. تظهر مستحقاتك الأسبوعية الأولى هنا بعد تسليم طلباتك.')}
        </p>
      ) : (
        <div className="space-y-2">
          {statements.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-sm font-semibold">
                  {s.period_start} → {s.period_end}
                </div>
                <div className="text-xs text-ink3">
                  {s.order_count} {text('orders', 'طلبات')} · {money(s.gross_sales_egp)} {text('sales', 'مبيعات')} · {money(s.commission_egp)} {text('commission', 'عمولة')}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="text-right">
                  <div className="text-base font-extrabold">{money(s.net_payable_egp)}</div>
                  {s.accounting_version !== 2 || s.review_required || s.paid_amount_egp == null ?
                    <div className="text-xs">{text('For review', 'للمراجعة')}</div> :
                    <div className="text-xs">
                      <div>{text('Driver cash', 'تحصيل المندوب')} {money(s.driver_cod_sales_egp ?? 0)} · {text('Venue cash', 'تحصيل المطعم')} {money(s.self_cod_sales_egp ?? 0)}</div>
                      <div>{text('Recorded payments', 'المدفوعات المسجلة')} {money(s.paid_amount_egp)}</div>
                      <strong>{s.net_payable_egp < 0 ? text('You owe', 'المتبقي عليكم') : text('Due to you', 'المتبقي لكم')} {money(Math.abs(s.net_payable_egp) - s.paid_amount_egp)}</strong>
                    </div>}
                  {s.paid_reference && <div className="break-all text-xs text-ink3">{s.paid_reference}</div>}
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${STATUS_STYLE[s.status]}`}>
                  {text(STATUS_LABEL[s.status], { paid: 'مدفوع', finalized: 'معتمد', draft: 'قيد الانتظار' }[s.status])}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
