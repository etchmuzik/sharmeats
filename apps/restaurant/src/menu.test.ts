import { beforeEach, expect, it, vi } from 'vitest';
import { getItemChoices, setChoiceAvailability, setItemAvailability, setBusyWindow } from './menu';

const client = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('./supabase', () => ({ getSupabase: () => client }));
beforeEach(() => vi.clearAllMocks());

it('keeps add-on identities and displays the merchant sort order including unavailable choices', async () => {
  const group = { id: 'g', name: 'Extras', modifier_options: [
    { id: 'b', name: 'Cheese', sort_order: 1, is_available: false },
    { id: 'a', name: 'Egg', sort_order: 0, is_available: true },
  ] };
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), order: vi.fn(() => query),
    then: (resolve: (v: unknown) => void) => resolve({ data: [group], error: null }) };
  client.from.mockReturnValue(query);
  expect((await getItemChoices('burger'))[0].modifier_options.map(o => [o.id, o.is_available])).toEqual([['a', true], ['b', false]]);
  expect(query.eq).toHaveBeenCalledWith('item_id', 'burger');
});

it('uses targeted repeatable stock assignments and propagates an unconfirmed write', async () => {
  client.rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: Error('offline') });
  await setChoiceAvailability('cheese', false);
  await expect(setChoiceAvailability('cheese', true)).rejects.toThrow('offline');
  expect(client.rpc).toHaveBeenNthCalledWith(1, 'merchant_set_modifier_option_available', { p_option_id: 'cheese', p_available: false });
  expect(client.rpc).toHaveBeenNthCalledWith(2, 'merchant_set_modifier_option_available', { p_option_id: 'cheese', p_available: true });
});

it('requires one affected row before confirming a dish stock update', async () => {
  const query = { update: () => query, eq: () => query, select: () => query,
    single: vi.fn().mockResolvedValue({ data: null, error: Error('No row updated') }) };
  client.from.mockReturnValue(query);
  await expect(setItemAvailability('burger', false)).rejects.toThrow('No row updated');
  expect(query.single).toHaveBeenCalledOnce();
});

it('applies and clears the busy estimate on the selected brand', async () => {
  client.rpc.mockResolvedValue({ error: null });
  await setBusyWindow('beach', 15, 60);
  await setBusyWindow('beach', 0, 60);
  expect(client.rpc).toHaveBeenNthCalledWith(1, 'set_busy_mode', { p_restaurant_id: 'beach', p_extra_minutes: 15, p_duration_minutes: 60 });
  expect(client.rpc).toHaveBeenNthCalledWith(2, 'set_busy_mode', { p_restaurant_id: 'beach', p_extra_minutes: 0, p_duration_minutes: 60 });
});

it('sends the chosen add-on restoration deadline and lets a second manual sellout cancel it', async () => {
  client.rpc.mockResolvedValue({ error: null });
  await setChoiceAvailability('cheese', false, '2026-12-01T14:00:00Z');
  await setChoiceAvailability('cheese', false);
  expect(client.rpc.mock.calls).toEqual([
    ['merchant_set_modifier_option_available', { p_option_id: 'cheese', p_available: false, p_restock_at: '2026-12-01T14:00:00Z' }],
    ['merchant_set_modifier_option_available', { p_option_id: 'cheese', p_available: false }],
  ]);
});
