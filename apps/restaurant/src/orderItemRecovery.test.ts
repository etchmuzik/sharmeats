import { expect, it, vi } from 'vitest';
import { getItemRecovery, proposeItemRecovery, normalizeRestaurantOrder, nextKitchenStep } from './orders';
const { rpc } = vi.hoisted(() => ({ rpc:vi.fn() }));
vi.mock('./supabase', () => ({ getSupabase: () => ({ rpc }) }));

it('proposes the exact selected line and reads back a lost acknowledgement on the kitchen tablet', async () => {
  const plain = { itemId:'pizza',name:'Pizza',quantity:1,notes:null,modifierChoices:[] };
  const special = { ...plain, notes:'No onions',modifierChoices:[{modifierName:'Size',optionName:'Large'}] };
  const ticket = normalizeRestaurantOrder({ id:'ticket',status:'preparing',items:[plain,special],address_snapshot:{} });
  const receipt = { id:'new',line_index:1,status:'pending' };
  rpc.mockResolvedValueOnce({ error:Error('offline') }).mockResolvedValueOnce({data:receipt,error:null});
  await expect(proposeItemRecovery(ticket,1,null,'previous')).rejects.toThrow('offline');
  expect(rpc).toHaveBeenCalledWith('propose_order_item_recovery',{
    p_order_id:'ticket',p_line_index:1,p_expected_line:special,p_replacement_id:null,p_previous_id:'previous',
  });
  expect(await getItemRecovery('ticket')).toEqual(receipt);
  expect(nextKitchenStep({...ticket,item_recovery_id:receipt.id})).toBeUndefined();
});
