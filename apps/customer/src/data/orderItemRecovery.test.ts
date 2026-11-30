import { expect, it, vi } from 'vitest';
import { allowedItemDecisions, confirmItemDecision, readCurrentItemRecovery, receiptShowsItemDecision, remainingOrderItems, type ItemRecovery } from './orderItemRecovery';

const now = Date.parse('2026-11-30T09:00:00Z');
const line = { itemId: 'meal', quantity: 1, name: 'Falafel', modifierChoices: [] };
const proposal: ItemRecovery = { id: 'prop', order_id: 'order', line_index: 0, status: 'pending', mode: 'replace',
  original_line: line, replacement_line: { ...line, itemId: 'other', name: 'Foul' }, order_total_egp: 68, proposed_total_egp: 68,
  expires_at: new Date(now + 60_000).toISOString(), refund_status: 'not_needed' };

it('offers approval only for an unexpired proposal with an exact replacement and a quoted total', () => {
  expect(allowedItemDecisions(proposal, now)).toEqual(['approve', 'cancel_order']);
  expect(allowedItemDecisions({ ...proposal, proposed_total_egp: null }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, replacement_line: null }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, mode: 'cancel_reorder' }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions(proposal, now + 60_000)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, status: 'expired' }, now)).toEqual(['cancel_order']);
});

it('never offers another decision once the customer has approved or cancelled', () => {
  for (const status of ['approved','cancelled'] as const) {
    expect(allowedItemDecisions({ ...proposal, status }, now)).toEqual([]);
  }
});

function scenario() {
  const source = {
    itemRecovery: vi.fn(async (): Promise<ItemRecovery | null> => proposal),
    get: vi.fn<Parameters<typeof readCurrentItemRecovery>[0]['get']>(async () => ({ id: 'order', status: 'accepted', totalEgp: 68, itemRecoveryId: proposal.id as string | null, items: [line] })),
    decideItemRecovery: vi.fn(async (_id: string, _decision: 'approve' | 'cancel_order'): Promise<ItemRecovery> => proposal),
  };
  const approve = (isCurrent = () => true) => confirmItemDecision(source, 'order', proposal.id, 'approve', isCurrent, () => now);
  return { source, approve };
}

it('reads the recorded replacement after losing the approval response and a second tap sends no write', async () => {
  const {source, approve} = scenario();
  const saved = { ...proposal, status: 'approved' as const };
  source.decideItemRecovery.mockImplementationOnce(async () => {
    source.itemRecovery.mockResolvedValue(saved);
    source.get.mockResolvedValue({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:null,items:[proposal.replacement_line!]});
    throw new Error('response lost after commit');
  });
  await expect(approve()).resolves.toMatchObject({ confirmed:true, attempted:true, proposal:saved });
  await expect(approve()).resolves.toMatchObject({ confirmed:true, attempted:false });
  expect(source.decideItemRecovery).toHaveBeenCalledExactlyOnceWith(proposal.id,'approve');
});

it('a fresh proposal, expired approval or superseded order pointer cannot authorize the old tap', async () => {
  const {source, approve} = scenario();
  source.itemRecovery.mockResolvedValueOnce({...proposal,id:'new'});
  source.get.mockResolvedValueOnce({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:'new',items:[line]});
  await expect(approve()).resolves.toMatchObject({attempted:false,confirmed:false,proposal:{id:'new'}});
  source.itemRecovery.mockResolvedValueOnce({...proposal,expires_at:new Date(now).toISOString()});
  await expect(approve()).resolves.toMatchObject({attempted:false,confirmed:false});
  source.get.mockResolvedValueOnce({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:'new',items:[line]});
  await expect(approve()).rejects.toThrow('Kitchen order changed');
  expect(source.decideItemRecovery).not.toHaveBeenCalled();
});

it('requires the original order, a matching line, and a readable current state before writing', async () => {
  const {source, approve} = scenario();
  source.itemRecovery.mockResolvedValueOnce({...proposal,order_id:'elsewhere'});
  await expect(approve()).rejects.toThrow('Unexpected kitchen request');
  source.get.mockResolvedValueOnce({id:'elsewhere',status:'accepted',totalEgp:68,itemRecoveryId:proposal.id,items:[line]});
  await expect(approve()).rejects.toThrow('Kitchen order unavailable');
  source.get.mockResolvedValueOnce({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:proposal.id,items:[{...line,itemId:'wrong-item'}]});
  await expect(approve()).rejects.toThrow('Kitchen order line changed');
  source.get.mockRejectedValueOnce(new Error('offline'));
  await expect(approve()).rejects.toThrow('offline');
  expect(source.decideItemRecovery).not.toHaveBeenCalled();
});

it('an unreadable, unchanged, or contradictory read after a write cannot confirm it or resend it', async () => {
  const {source, approve} = scenario();
  source.decideItemRecovery.mockResolvedValue({...proposal,status:'approved',order_id:'another'});
  await expect(approve()).resolves.toMatchObject({attempted:true,confirmed:false});
  source.itemRecovery.mockResolvedValueOnce(proposal).mockResolvedValueOnce({...proposal,status:'approved'});
  await expect(approve()).rejects.toThrow('Kitchen order line changed');
  source.itemRecovery.mockResolvedValueOnce(proposal).mockRejectedValueOnce(new Error('offline on readback'));
  await expect(approve()).rejects.toThrow('offline on readback');
  expect(source.decideItemRecovery).toHaveBeenCalledTimes(3);
});

it('abandons an old screen during its preflight, and cancellation needs a cancelled order', async () => {
  const {source, approve} = scenario();
  let current = true;
  source.itemRecovery.mockImplementationOnce(async () => { current=false;return proposal; });
  await expect(approve(() => current)).resolves.toMatchObject({attempted:false,confirmed:false});
  expect(source.decideItemRecovery).not.toHaveBeenCalled();
  source.itemRecovery.mockResolvedValue({...proposal,status:'cancelled'});
  await expect(readCurrentItemRecovery(source,'order')).rejects.toThrow('Cancellation unconfirmed');
  source.get.mockResolvedValue({id:'order',status:'cancelled',itemRecoveryId:null,totalEgp:68,items:[line]});
  await expect(readCurrentItemRecovery(source,'order')).resolves.toMatchObject({status:'cancelled'});
});

it('honors an explicit cancellation after expiry and reads the paid order’s refund status after response loss', async () => {
  const {source} = scenario();
  const expired = {...proposal, status:'expired' as const};
  const cancelled = {...proposal, status:'cancelled' as const, refund_status:'review_required' as const};
  source.itemRecovery.mockResolvedValue(expired);
  source.decideItemRecovery.mockImplementationOnce(async () => {
    source.itemRecovery.mockResolvedValue(cancelled);
    source.get.mockResolvedValue({id:'order',status:'cancelled',totalEgp:68,itemRecoveryId:null,items:[line]});
    throw new Error('Lost cancellation receipt');
  });
  const result = await confirmItemDecision(source, 'order', proposal.id, 'cancel_order', () => true, () => now);
  expect(result).toEqual({proposal:cancelled,confirmed:true,attempted:true});
  expect(source.decideItemRecovery).toHaveBeenCalledExactlyOnceWith(proposal.id,'cancel_order');
});

it('requires identical portions, preparation notes, and recorded price for the selected meal', async () => {
  const {source,approve} = scenario();
  const cheese = {modifierId:'extra',modifierName:'Extras',optionId:'cheese',optionName:'Cheese',quantity:2,priceDeltaEgp:30,unitPriceDeltaEgp:15};
  const original = {...line,modifierChoices:[cheese],notes:'Sauce on the side',basePriceEgp:100,lineTotalEgp:130};
  source.itemRecovery.mockResolvedValue({...proposal,original_line:original});
  for (const changed of [{...original,notes:'No onion'},{...original,modifierChoices:[{...cheese,quantity:1}]},
    {...original,modifierChoices:[{...cheese,modifierName:'Remove'}]},{...original,lineTotalEgp:120}]) {
    source.get.mockResolvedValue({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:'prop',items:[changed]});
    await expect(approve()).rejects.toThrow('Kitchen order line changed');
  }
  expect(source.decideItemRecovery).not.toHaveBeenCalled();
  source.get.mockResolvedValue({id:'order',status:'accepted',totalEgp:68,itemRecoveryId:'prop',items:[original]});
  await expect(readCurrentItemRecovery(source,'order')).resolves.toMatchObject({id:'prop'});
});

it('keeps the other recipes in their original order when a whole order was cancelled for one unavailable line', () => {
  const single = {...line,notes:'No onion',modifierChoices:[{modifierName:'Extras',optionName:'Cheese',quantity:1}]};
  const double = {...line,notes:'Sauce separately',modifierChoices:[{modifierName:'Extras',optionName:'Cheese',quantity:2}]};
  const last = {...line,itemId:'tea',name:'Tea'};
  const order = {id:'o',status:'cancelled' as const,items:[single,double,last]};
  const cancelled = {...proposal,status:'cancelled' as const,order_id:'o',line_index:1,original_line:double};
  expect(remainingOrderItems(order,cancelled)).toEqual([single,last]);
  expect(remainingOrderItems(order,{...cancelled,original_line:single})).toEqual([]);
  expect(remainingOrderItems(order,{...cancelled,order_id:'other'})).toEqual([]);
  expect(remainingOrderItems(order,{...cancelled,status:'pending'})).toEqual([]);
  expect(remainingOrderItems({...order,status:'accepted'},cancelled)).toEqual([]);
  expect(remainingOrderItems({...order,itemRecoveryId:'new-request'},cancelled)).toEqual([]);
});

it('refreshes a stale receipt once the kitchen decision is known and accepts a receipt that already reflects it', () => {
  const order = {id: 'order', status: 'accepted' as const, totalEgp: 68, itemRecoveryId: null, items: [line]};
  const approved = {...proposal, status: 'approved' as const};
  const cancelled = {...proposal, status: 'cancelled' as const};
  expect(receiptShowsItemDecision(order, approved)).toBe(false);
  expect(receiptShowsItemDecision({...order, items: [proposal.replacement_line!]}, approved)).toBe(true);
  expect(receiptShowsItemDecision(order, cancelled)).toBe(false);
  expect(receiptShowsItemDecision({...order, status: 'cancelled'}, cancelled)).toBe(true);
  expect(receiptShowsItemDecision({...order, status: 'cancelled', itemRecoveryId: 'other'}, cancelled)).toBe(false);
});
