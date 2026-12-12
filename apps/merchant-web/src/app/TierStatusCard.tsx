'use client';

import { useEffect, useState } from 'react';
import { useMerchantLanguage } from './MerchantLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

interface TierStatus {
  tier: 'bronze' | 'silver' | 'gold';
  ordersRolling90d: number;
  commissionPct: number | null;
  featured: boolean;
}

type Phase = { state: 'loading' } | { state: 'ready'; status: TierStatus } | { state: 'error' };

const TIER_LABEL: Record<TierStatus['tier'], string> = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };
// Verified against supabase/migrations/042_loyalty_ledger.sql platform_settings
// seed rows: loyalty_restaurant_silver_threshold = 50, loyalty_restaurant_gold_threshold = 200
// (rolling-90d delivered order counts).
const NEXT_THRESHOLD: Record<TierStatus['tier'], number | null> = { bronze: 50, silver: 200, gold: null };

export function TierStatusCard({ restaurantId }: { restaurantId: string }) {
  const { text } = useMerchantLanguage();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.rpc('my_restaurant_tiers');
      if (cancelled) return;
      const row = Array.isArray(data) && data.find(item => item.restaurant_id === restaurantId);
      if (error || !row) {
        setPhase({ state: 'error' });
        return;
      }
      setPhase({
        state: 'ready',
        status: {
          tier: row.tier,
          ordersRolling90d: row.orders_rolling_90d,
          commissionPct: row.commission_pct,
          featured: row.featured,
        },
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [restaurantId]);

  if (phase.state === 'loading') {
    return <div className="rounded-2xl border border-line bg-white p-4 shadow-sm">{text('Loading tier…','جارٍ تحميل المستوى…')}</div>;
  }
  if (phase.state === 'error') {
    return null; // non-critical widget; fail silently rather than block the order queue
  }

  const { status } = phase;
  const nextThreshold = NEXT_THRESHOLD[status.tier];
  const ordersToNext = nextThreshold ? Math.max(0, nextThreshold - status.ordersRolling90d) : 0;

  return (
    <div className="rounded-2xl border border-line bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink">{text(TIER_LABEL[status.tier] + ' tier', 'المستوى ' + {bronze:'البرونزي',silver:'الفضي',gold:'الذهبي'}[status.tier])}</h2>
        {status.featured && (
          <span className="rounded-full bg-accent/10 px-3 py-1 text-xs font-semibold text-accent">{text('Featured','مميز')}</span>
        )}
      </div>
      <p className="mt-2 text-xs text-ink2">
        {status.ordersRolling90d} {text('orders (90d)', 'طلب خلال ٩٠ يومًا')}{status.commissionPct != null && ` · ${text('commission','العمولة')} ${status.commissionPct.toFixed(1)}%`}
      </p>
      {nextThreshold && (
        <p className="mt-1 text-xs text-ink3">{ordersToNext} {text('more orders to next tier','طلب للوصول للمستوى التالي')}</p>
      )}
    </div>
  );
}
