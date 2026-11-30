import { beforeEach, expect, it, vi } from 'vitest';
import { getItemChoices, getMenuItems, menuRefreshDelay, parseRestockMinutes, setChoiceAvailability, setItemAvailability, setBusyWindow, type MenuItem } from './menu';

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
  client.rpc.mockResolvedValueOnce({ error: null });
  const query = { update: () => query, eq: () => query, select: () => query,
    single: vi.fn().mockResolvedValue({ data: null, error: Error('No row updated') }) };
  client.from.mockReturnValue(query);
  await expect(setItemAvailability('burger', false)).rejects.toThrow('No row updated');
  expect(query.single).toHaveBeenCalledOnce();
});

it('reads server-effective dish stock at checkout time and after an ambiguous timer write', async () => {
  const requested = '2026-12-01T13:00:00Z';
  const row = { id: 'burger', is_available: false, restock_at: '2026-12-01T15:00:00+02:00' } as MenuItem;
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), order: vi.fn(() => query),
    single: vi.fn().mockResolvedValue({ data: row, error: null }),
    then: (resolve: (value: unknown) => void) => resolve({ data: [row], error: null }) };
  client.from.mockReturnValue(query);
  client.rpc.mockRejectedValueOnce(new Error('acknowledgement lost'));
  expect(await getMenuItems('kitchen')).toEqual([row]);
  expect(await setItemAvailability('burger', false, requested)).toEqual({ item: row, confirmed: true });
  expect(query.select).toHaveBeenCalledWith(expect.stringContaining('is_available:item_in_stock, restock_at'));
  expect(query.eq).toHaveBeenCalledWith('restaurant_id', 'kitchen');
  expect(query.eq).toHaveBeenCalledWith('id', 'burger');
  expect(client.rpc).toHaveBeenCalledWith('merchant_set_menu_item_available',
    { p_item_id: 'burger', p_available: false, p_restock_at: requested });
});

it('uses the database clock for relative timers and reports the actual retained deadline after a lost reply', async () => {
  const row = { id: 'burger', is_available: false, restock_at: '2026-12-01T13:00:00Z' } as MenuItem;
  const query = { select: () => query, eq: () => query, single: vi.fn().mockResolvedValue({ data: row, error: null }) };
  client.from.mockReturnValue(query);
  client.rpc.mockResolvedValueOnce({ error: null }).mockRejectedValueOnce(new Error('unconfirmed')).mockResolvedValue({ error: null });
  expect(await setItemAvailability('burger', false, 30)).toEqual({ item: row, confirmed: true });
  expect(await setItemAvailability('burger', false, 30)).toEqual({ item: row, confirmed: false });
  expect(client.rpc).toHaveBeenCalledWith('merchant_set_menu_item_available',
    { p_item_id: 'burger', p_available: false, p_duration_minutes: 30 });
  await setChoiceAvailability('cheese', false, 30);
  expect(client.rpc).toHaveBeenLastCalledWith('merchant_set_modifier_option_available',
    { p_option_id: 'cheese', p_available: false, p_duration_minutes: 30 });
  query.single.mockResolvedValue({ data: { ...row, restock_at: null, is_available: true }, error: null });
  expect((await setItemAvailability('burger', true)).confirmed).toBe(true);
  expect(client.rpc).toHaveBeenLastCalledWith('merchant_set_menu_item_available', { p_item_id: 'burger', p_available: true });
});

it('accepts Arabic numerals, respects server duration bounds and checks due stock even when the worker is late', () => {
  expect(parseRestockMinutes('٣٠')).toBe(30);
  expect(parseRestockMinutes('10080')).toBe(10080);
  for (const invalid of ['', '0', '-2', '10081', '1.5', '1e3']) expect(parseRestockMinutes(invalid)).toBeNull();
  const due = { is_available: false, restock_at: '2026-12-01T13:00:00Z' } as MenuItem;
  const time = Date.parse(due.restock_at!);
  expect(menuRefreshDelay([due], time - 500)).toBe(700);
  expect(menuRefreshDelay([due], time + 100)).toBe(15000);
  expect(menuRefreshDelay([{ ...due, is_available: true }], time + 100)).toBe(60000);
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
