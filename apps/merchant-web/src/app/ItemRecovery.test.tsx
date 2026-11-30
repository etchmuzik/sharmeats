import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LanguageSwitch, MerchantLanguageProvider } from './MerchantLanguage';
import { OrderCard } from './OrderCard';
import type { MerchantOrder } from '@/lib/types';

const client = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));
const line = { itemId:'lime', name:'Lime', quantity:2, basePriceEgp:100, lineTotalEgp:200, modifierChoices:[] };
const order = { id:'ticket', restaurant_id:'r', short_code:'P1', status:'preparing', items:[line], total_egp:210,
 subtotal_egp:200,delivery_fee_egp:10,placed_at:'2026-11-30T09:00:00Z',eta_at:'2026-11-30T10:00:00Z',scheduled_for:null,
 aggregate_allergens:[], payment_method:'cash_on_delivery',payment_status:'pending',fulfillment_type:'platform',kitchen_notes:null,address_snapshot:null } satisfies MerchantOrder;

it('sends the exact kitchen line and replacement, and keeps the ticket on hold after a lost response', async () => {
  const proposal = { id:'prop',status:'pending',line_index:0,replacement_line:{name:'Orange'} };
  let seen = false;
  const menu = { select: () => menu, eq: () => menu, order: () => ({data:[{id:'orange',name:'Orange',price_egp:100}],error:null}) };
  client.from.mockReturnValue(menu);
  client.rpc.mockImplementation(name => {
    if (name==='get_order_item_recovery') return Promise.resolve({data:seen ? proposal : null,error:null});
    seen = true;
    return Promise.resolve({data:null,error:Error('lost response')});
  });
  render(<MerchantLanguageProvider><LanguageSwitch/><OrderCard order={order} onPrimary={{label:'Ready',run:vi.fn()}}/></MerchantLanguageProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  fireEvent.change(await screen.findByLabelText('Suggested replacement'),{target:{ value:'orange' }});
  fireEvent.click(screen.getByRole('button',{name:'Send to customer'}));
  expect(client.rpc).toHaveBeenCalledWith('propose_order_item_recovery',{p_order_id:'ticket',p_line_index:0,p_expected_line:line,p_replacement_id:'orange',p_previous_id:null});
  await screen.findByRole('alert');
  expect(screen.queryByRole('button',{name:'Ready'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  await screen.findByText(/Waiting for the customer/);
  expect(screen.queryByRole('button',{name:'Ready'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'العربية'}));
  expect(screen.getByRole('status')).toHaveTextContent('ننتظر قرار العميل');
});

it('can ask the customer to cancel when replacement menu lookup fails', async () => {
  const menu = { select: () => menu, eq: () => menu, order: () => Promise.reject(Error('menu unavailable')) };
  client.from.mockReturnValue(menu);
  client.rpc.mockImplementation(name => Promise.resolve({ data: name === 'get_order_item_recovery' ? null :
    { id: 'cancel-request', status: 'pending', line_index: 0 }, error: null }));
  render(<OrderCard order={order} />);
  fireEvent.click(screen.getByRole('button', { name: 'Item unavailable' }));
  await screen.findByText(/replacement menu is unavailable/);
  fireEvent.click(screen.getByRole('button', { name: 'Send to customer' }));
  expect(client.rpc).toHaveBeenCalledWith('propose_order_item_recovery', {
    p_order_id: 'ticket', p_line_index: 0, p_expected_line: line, p_replacement_id: null, p_previous_id: null,
  });
  await screen.findByText(/Waiting for the customer/);
});

it('keeps an approved replacement visible when a live ticket releases its hold', async () => {
  const request = { id: 'r', status: 'pending', line_index: 0, replacement_line: { name: 'Orange' } };
  const menu = { select: () => menu, eq: () => menu, order: () => Promise.resolve({data: [], error: null}) };
  client.from.mockReturnValue(menu);
  client.rpc.mockResolvedValue({ data: request, error: null });
  const view = render(<OrderCard order={{...order, item_recovery_id: 'r'}} onPrimary={{label: 'Ready', run: vi.fn()}} />);
  await screen.findByText(/Waiting for the customer/);
  expect(screen.queryByRole('button', { name: 'Ready' })).not.toBeInTheDocument();
  client.rpc.mockResolvedValue({ data: {...request, status: 'approved'}, error: null });
  view.rerender(<OrderCard order={{...order, item_recovery_id: null}} onPrimary={{label: 'Ready', run: vi.fn()}} />);
  await screen.findByText(/Customer approved the replacement/);
  expect(screen.getByRole('button', { name: 'Ready' })).toBeEnabled();
});
