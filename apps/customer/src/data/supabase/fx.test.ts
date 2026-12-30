import { expect, it, vi } from 'vitest';
import { fxRepoSupabase } from './fx';

const rpc = vi.fn();
vi.mock('./client', () => ({ getSupabase: () => ({ rpc }) }));

it('preserves the RPC deadline and only accepts an explicit fresh flag', async () => {
  const row = {
    quote_currency: 'EUR', rate: '55.12', source: 'manual',
    effective_at: '2026-07-30T08:00:00Z', stale_after: '2026-07-30T09:00:00Z',
  };
  rpc.mockResolvedValue({ data: [{ ...row, stale: false }, row, { ...row, stale: 'false' }] });
  const rates = await fxRepoSupabase.currentRates();
  expect(rpc).toHaveBeenCalledWith('current_fx_rates');
  expect(rates[0]).toMatchObject({ staleAfter: row.stale_after, rate: 55.12 });
  expect(rates.map(rate => rate.stale)).toEqual([false, true, true]);
});
