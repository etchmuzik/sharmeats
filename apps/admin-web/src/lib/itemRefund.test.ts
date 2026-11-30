import { beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { confirmItemRefund, readItemRefund } from './itemRefund';

let pending = false;
const q = { select: () => q, eq: () => q, in: () => q, maybeSingle: () => ({data:pending ? {status:'requested'} : null,error:null}) };
const client = { from: () => q, rpc:vi.fn(), auth:{mfa:{getAuthenticatorAssuranceLevel:vi.fn()}}, functions:{invoke:vi.fn()} };
const sb = client as unknown as SupabaseClient;
beforeEach(() => {
  vi.clearAllMocks(); pending=false;
  client.rpc.mockResolvedValue({ data:{status:'cancelled',refund_status:'review_required',order_total_egp:210} });
  client.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({data:{currentLevel:'aal2'}});
});
it('checks the amount and verified admin session before sending a full card refund', async () => {
  expect((await readItemRefund(sb,'o')).amount).toBe(210);
  await confirmItemRefund(sb,'o',209);
  expect(client.functions.invoke).not.toHaveBeenCalled();
  client.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({data:{currentLevel:'aal1'}});
  expect((await confirmItemRefund(sb,'o',210)).error).toBe('mfa');
  expect(client.functions.invoke).not.toHaveBeenCalled();
});
it('retains the uncertain claim without retrying and reports verified payment state on readback',async () => {
  client.functions.invoke.mockImplementation(() => { pending=true; return {error:Error('lost response')}; });
  expect((await confirmItemRefund(sb,'o',210)).review.state).toBe('pending');
  await confirmItemRefund(sb,'o',210);
  expect(client.functions.invoke).toHaveBeenCalledExactlyOnceWith('paymob-refund',{body:{orderId:'o',reason:'Order cancelled after an item became unavailable'}});
  client.rpc.mockResolvedValue({data:{status:'cancelled',refund_status:'refunded'}});
  expect((await readItemRefund(sb,'o')).state).toBe('refunded');
});
