import { beforeEach, expect, it, vi } from 'vitest';
import { cartRepoSupabase } from './cart';

const h = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn(), session: vi.fn() }));
vi.mock('./client', () => ({ getSupabase: () => ({
  rpc: h.rpc, auth: { getSession: h.session }, from: () => ({ select: () => ({ maybeSingle: h.read }) }),
}) }));

const row = { restaurant_id: 'venue', items: [{ item_id:'dish', quantity:1 }], kitchen_notes: 'Separate sauces',
  version:2, updated_at:'', expires_at:'' };
const input = { restaurantId:'venue', lines:[{ itemId:'dish', quantity:1, modifierOptionIds:[] }],
  kitchenNotes: 'Separate sauces', aggregateAllergens:['sesame'] as ('sesame')[], expectedVersion:1 };
const missing = { code:'PGRST202', message:'Could not find the function public.upsert_my_cart_with_allergens' };
const success = { data:[{ version:2, updated_at:'', expires_at:'' }], error:null };
beforeEach(() => {
  vi.resetAllMocks();
  h.session.mockResolvedValue({ data:{session:{access_token:'fixture-customer-a'}}, error:null });
});

it('distinguishes verified zero alerts and an unknown old row, treating malformed alerts as unknown', async () => {
  for (const [raw, expected] of [[{}, undefined], [{aggregate_allergens:null}, undefined],
    [{aggregate_allergens:[]}, []], [{aggregate_allergens:['sesame','sesame']}, ['sesame']],
    [{aggregate_allergens:['sesame','unrecognized']}, undefined]] as const) {
    h.read.mockResolvedValueOnce({data:{ ...row, ...raw },error:null});
    expect(await cartRepoSupabase.get()).toMatchObject({kitchenNotes:'Separate sauces',aggregateAllergens:expected});
  }
});

it('falls back only for an absent RPC, using the original caller credential and item identities', async () => {
  const first = vi.fn(async () => ({ data:null, error:missing }));
  const fallback = vi.fn(async () => success);
  h.rpc.mockReturnValueOnce({setHeader:first}).mockReturnValueOnce({setHeader:fallback});
  expect(await cartRepoSupabase.upsert(input)).toMatchObject({ok:true,version:2});
  expect(h.rpc.mock.calls.map(call => call[0])).toEqual(['upsert_my_cart_with_allergens','upsert_my_cart']);
  expect(h.rpc.mock.calls[0][1]).toMatchObject({p_aggregate_allergens:['sesame'],p_kitchen_notes:'Separate sauces',p_expected_version:1});
  expect(h.rpc.mock.calls[1][1]).not.toHaveProperty('p_aggregate_allergens');
  expect(first.mock.calls).toEqual(fallback.mock.calls);
  expect(h.session).toHaveBeenCalledTimes(1);
});

it('keeps an ambiguous or failed save on-device and does not repeat any mutation after identity teardown', async () => {
  const isCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
  h.rpc.mockReturnValueOnce({setHeader:async () => ({data:null,error:missing})});
  await expect(cartRepoSupabase.upsert({...input,isCurrent})).rejects.toThrow('CART_CHANGED');
  const denied = {code:'42501',message:'permission denied'};
  h.rpc.mockReturnValueOnce({setHeader:async () => ({data:null,error:denied})});
  await expect(cartRepoSupabase.upsert(input)).rejects.toEqual(denied);
  h.rpc.mockReturnValueOnce({setHeader:async () => { throw new Error('response lost'); }});
  await expect(cartRepoSupabase.upsert(input)).rejects.toThrow('response lost');
  expect(h.rpc.mock.calls.map(call => call[0])).toEqual(Array(3).fill('upsert_my_cart_with_allergens'));
});
