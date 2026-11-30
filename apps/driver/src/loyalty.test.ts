import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMyTier } from './loyalty';
import { translate } from './i18n';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./supabase', () => ({ getSupabase: () => ({ rpc }) }));

describe('driver tier screen data', () => {
  beforeEach(() => rpc.mockReset());

  it('distinguishes a new driver from a failed request, then recovers on retry', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce({ data: [{
        tier: 'silver', deliveries_rolling_90d: 90, bonus_per_delivery_egp: 4,
        first_look_seconds: 10, acceptance_rate_snapshot: 76.5, rating_snapshot: 4.7,
      }], error: null });

    await expect(loadMyTier()).resolves.toEqual({ status: 'loaded', tier: null });
    await expect(loadMyTier()).resolves.toEqual({ status: 'error' });
    await expect(loadMyTier()).resolves.toEqual({ status: 'error' });
    await expect(loadMyTier()).resolves.toEqual({ status: 'loaded', tier: {
      tier: 'silver', deliveriesRolling90d: 90, bonusPerDeliveryEgp: 4,
      firstLookSeconds: 10, acceptanceRateSnapshot: 76.5, ratingSnapshot: 4.7,
    } });
    expect(rpc).toHaveBeenCalledWith('my_driver_tier');
  });

  it('localizes the Arabic status, level and remaining delivery count', () => {
    expect(translate('ar', 'tier.empty')).toBe('لم يُحسب مستواك بعد.');
    expect(translate('ar', 'tier.loadError')).toBe('تعذر تحميل مستواك.');
    expect(translate('ar', 'tier.heading', {tier: translate('ar', 'tier.silver')})).toBe('المستوى الفضي');
    expect(translate('ar', 'tier.next', {tier: translate('ar', 'tier.gold'), count: '١١٠'}))
      .toBe('عدد التوصيلات المتبقية للمستوى الذهبي: ١١٠');
  });
});
