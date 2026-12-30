import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { LanguageSwitch, MerchantLanguageProvider } from './MerchantLanguage';
import { OrderCard } from './OrderCard';
import type { MerchantOrder } from '@/lib/types';

const client = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));
const line = { itemId:'lime', name:'Lime', quantity:2, basePriceEgp:100, lineTotalEgp:200, modifierChoices:[] };
const order = { id:'ticket', restaurant_id:'r', short_code:'P1', status:'preparing', items:[line], total_egp:210,
 subtotal_egp:200,delivery_fee_egp:10,placed_at:'2026-11-30T09:00:00Z',eta_at:'2026-11-30T10:00:00Z',scheduled_for:null,
 aggregate_allergens:[], payment_method:'cash_on_delivery',payment_status:'pending',fulfillment_type:'platform',kitchen_notes:null,address_snapshot:null } satisfies MerchantOrder;
const preview = { mode:'replace', reason:'can_replace', order_id:'ticket', line_index:0, previous_id:null, original_line:line,
  replacement_id:'orange', replacement_line:{name:'Orange'}, order_total_egp:210 };
const proposal = { id:'prop', order_id:'ticket', status:'pending', line_index:0, mode:'replace',
  replacement_line:{name:'Orange'}, expires_at:'2026-11-30T09:10:00Z' };
const send = () => screen.getByRole('button',{name:'Send to customer'});

beforeEach(() => {
  sessionStorage.clear();
  client.rpc.mockReset();
  client.from.mockReset();
  const menu = { select: () => menu, eq: () => menu, order: () => Promise.resolve({data:[
    {id:'orange',name:'Orange',price_egp:100,is_available:true},
    {id:'mango',name:'Mango',price_egp:120,is_available:true}],error:null}) };
  client.from.mockReturnValue(menu);
});

it('sends the reviewed recipe and recovers a lost reply with a read while keeping preparation on hold', async () => {
  let seen = false;
  client.rpc.mockImplementation(name => {
    if (name==='get_order_item_recovery') return Promise.resolve({data:seen ? proposal : null,error:null});
    if (name==='preview_order_item_recovery') return Promise.resolve({data:preview,error:null});
    seen = true;
    return Promise.resolve({data:null,error:Error('lost response')});
  });
  render(<MerchantLanguageProvider><LanguageSwitch/><OrderCard order={order} onPrimary={{label:'Ready',run:vi.fn()}}/></MerchantLanguageProvider>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  await screen.findByRole('option', {name: /Orange/});
  fireEvent.change(screen.getByLabelText('Suggested replacement'),{target:{ value:'orange' }});
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  expect(client.rpc).toHaveBeenCalledWith('propose_reviewed_order_item_recovery',{p_order_id:'ticket',p_line_index:0,p_expected_line:line,p_replacement_id:'orange',p_previous_id:null,p_expected_preview:preview});
  await screen.findByRole('alert');
  expect(screen.queryByRole('button',{name:'Ready'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  await screen.findByText(/Waiting for the customer/);
  expect(screen.queryByRole('button',{name:'Ready'})).not.toBeInTheDocument();
  expect(client.rpc.mock.calls.filter(([name])=>name==='propose_reviewed_order_item_recovery')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:'العربية'}));
  expect(screen.getByRole('status')).toHaveTextContent('ننتظر قرار العميل');
});

it('requires an explicit cancellation request even when the replacement menu is offline', async () => {
  const menu = { select: () => menu, eq: () => menu, order: () => Promise.reject(Error('menu unavailable')) };
  client.from.mockReturnValue(menu);
  const cancel = {...preview, mode:'cancel_reorder',reason:'cancel_requested',replacement_id:null,replacement_line:null};
  client.rpc.mockImplementation(name => Promise.resolve({data: name==='get_order_item_recovery' ? null :
    name==='preview_order_item_recovery' ? cancel : {...proposal,mode:'cancel_reorder',replacement_line:null},error:null}));
  render(<OrderCard order={order} />);
  fireEvent.click(screen.getByRole('button', { name: 'Item unavailable' }));
  await screen.findByText(/replacement menu is unavailable/);
  expect(send()).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Suggested replacement'),{target:{value:'cancel'}});
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  await screen.findByText(/Waiting for the customer/);
  expect(client.rpc).toHaveBeenCalledWith('propose_reviewed_order_item_recovery', {
    p_order_id:'ticket',p_line_index:0,p_expected_line:line,p_replacement_id:null,p_previous_id:null,p_expected_preview:cancel,
  });
});

it('an ineligible or stale replacement never sends a cancellation or a superseded preview', async () => {
  let resolveOld!: (response: unknown) => void;
  const old = new Promise(resolve => { resolveOld=resolve; });
  client.rpc.mockImplementation((name,args) => {
    if(name==='get_order_item_recovery') return Promise.resolve({data:null,error:null});
    return args.p_replacement_id==='orange' ? old : Promise.resolve({data:{...preview,mode:'cancel_reorder',reason:'different_price',replacement_id:'mango'},error:null});
  });
  render(<OrderCard order={order}/>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  await screen.findByRole('option', {name: /Orange/});
  const select = screen.getByLabelText('Suggested replacement');
  fireEvent.change(select,{target:{value:'orange'}});
  await waitFor(() => expect(client.rpc).toHaveBeenCalledWith('preview_order_item_recovery',expect.objectContaining({p_replacement_id:'orange'})));
  fireEvent.change(select,{target:{value:'mango'}});
  await screen.findByText(/changes the price/);
  resolveOld({data:preview,error:null});
  await waitFor(() => expect(send()).toBeDisabled());
  fireEvent.click(send());
  expect(client.rpc.mock.calls.map(([name])=>name)).not.toContain('propose_reviewed_order_item_recovery');
});

it('a catalogue change at send asks for a fresh decision without setting a hold', async () => {
  let finishRead!: () => void;
  let reads = 0;
  client.rpc.mockImplementation(name => {
    if (name === 'get_order_item_recovery' && ++reads > 1) {
      return new Promise(resolve => { finishRead = () => resolve({data:null, error:null}); });
    }
    return Promise.resolve(name === 'get_order_item_recovery' ? {data:null,error:null} :
      name === 'preview_order_item_recovery' ? {data:preview,error:null} : {data:null,error:{message:'RECOVERY_PREVIEW_CHANGED'}});
  });
  render(<OrderCard order={order} onPrimary={{label:'Ready',run:vi.fn()}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  await screen.findByRole('option', {name: /Orange/});
  fireEvent.change(screen.getByLabelText('Suggested replacement'),{target:{value:'orange'}});
  await waitFor(() => expect(send()).toBeEnabled()); fireEvent.click(send());
  await waitFor(() => expect(reads).toBe(2));
  expect(screen.queryByRole('button', {name:'Ready'})).toBeNull();
  await act(async () => finishRead());
  await screen.findByText(/order or menu changed/);
  expect(send()).toBeDisabled();
  expect(screen.getByRole('button',{name:'Ready'})).toBeEnabled();
});

it.each([true, false])('keeps approval visible after a ticket changes columns (session storage available: %s)', async (available) => {
  const storage = available ? undefined : vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  try {
    client.rpc.mockResolvedValue({ data: proposal, error: null });
    const view = render(<OrderCard order={{...order, item_recovery_id: 'prop'}} onPrimary={{label: 'Ready', run: vi.fn()}} />);
    await screen.findByText(/Waiting for the customer/);
    expect(client.from).not.toHaveBeenCalled();
    client.rpc.mockResolvedValue({ data: {...proposal,status:'approved'}, error: null });
    view.unmount();
    render(<OrderCard order={{...order,item_recovery_id:null}} onPrimary={{label:'Ready',run:vi.fn()}}/>);
    await screen.findByText(/Customer approved the replacement/);
    expect(screen.getByRole('button',{name:'Ready'})).toBeEnabled();
    expect(sessionStorage.getItem('sharmeats.pending-kitchen-request.ticket')).toBeNull();
  } finally { storage?.mockRestore(); }
});

it('suspends physical preparation during send and rechecks the same request after reopening', async () => {
  let failWrite!: () => void;
  let committed=false;
  client.rpc.mockImplementation(name => {
    if (name==='get_order_item_recovery') return Promise.resolve({data:committed ? proposal : null,error:null});
    if (name==='preview_order_item_recovery') return Promise.resolve({data:preview,error:null});
    return new Promise(resolve => { failWrite=()=>{ committed=true; resolve({data:null,error:Error('Connection closed')}); }; });
  });
  const ui = <OrderCard order={order} onPrimary={{label:'Ready',run:vi.fn()}}/>;
  const first=render(ui);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  await screen.findByRole('option', {name: /Orange/});
  fireEvent.change(screen.getByLabelText('Suggested replacement'),{target:{value:'orange'}});
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  expect(screen.queryByRole('button',{name:'Ready'})).toBeNull();
  failWrite(); await screen.findByRole('alert');
  first.unmount(); render(ui);
  expect(screen.queryByRole('button',{name:'Ready'})).toBeNull();
  await screen.findByText(/Waiting for the customer/);
  expect(client.rpc.mock.calls.filter(([name])=>name==='propose_reviewed_order_item_recovery')).toHaveLength(1);
  expect(sessionStorage.getItem('sharmeats.pending-kitchen-request.ticket')).toBe('1');
});

it('keeps an unsent request open, with its choice, when the ticket moves to another lane', async () => {
  client.rpc.mockImplementation(name => Promise.resolve({data: name==='get_order_item_recovery' ? null :
    name==='preview_order_item_recovery' ? preview : proposal,error:null}));
  const first=render(<OrderCard order={order}/>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  await screen.findByRole('option', {name: /Orange/});
  fireEvent.change(screen.getByLabelText('Suggested replacement'),{target:{value:'orange'}});
  await waitFor(() => expect(send()).toBeEnabled());

  first.unmount(); const second=render(<OrderCard order={order}/>);
  await screen.findByRole('option', {name: /Orange/});
  expect(screen.getByLabelText('Suggested replacement')).toHaveValue('orange');
  await waitFor(() => expect(send()).toBeEnabled());
  expect(client.rpc.mock.calls.filter(([name])=>name==='propose_reviewed_order_item_recovery')).toHaveLength(0);

  fireEvent.click(send());
  await screen.findByText(/Waiting for the customer/);
  expect(sessionStorage.getItem('sharmeats.item-request-draft.ticket')).toBeNull();
  second.unmount();
});

it('stays closed on a moved ticket once the cook closes it', async () => {
  client.rpc.mockResolvedValue({data:null,error:null});
  const first=render(<OrderCard order={order}/>);
  fireEvent.click(screen.getByRole('button',{name:'Item unavailable'}));
  fireEvent.click(await screen.findByRole('button',{name:'Close'}));
  first.unmount(); render(<OrderCard order={order}/>);
  expect(screen.getByRole('button',{name:'Item unavailable'})).toBeInTheDocument();
});

// The existing unmount tests wait for the editor to render. Moving this key
// during the same React event can unmount the old editor before its effects run.
function MovingTicket({ moveOn }: { moveOn: 'open' | 'line' | 'choice' | 'close' }) {
  const [lane, setLane] = useState(0);
  const move = () => setLane(value => value + 1);
  const second = { ...line, itemId: 'lemon', name: 'Lemon' };
  return <div
    data-testid="ticket-lane"
    data-lane={lane}
    onClick={event => {
      const label = (event.target as HTMLElement).textContent;
      if ((moveOn === 'open' && label === 'Item unavailable') || (moveOn === 'close' && label === 'Close')) move();
    }}
    onChange={() => { if (moveOn === 'line' || moveOn === 'choice') move(); }}
  >
    <OrderCard key={lane} order={{ ...order, items: [line, second] }} />
  </div>;
}

it.each(['open', 'line', 'choice', 'close'] as const)('keeps the latest draft when a lane moves during %s', async moveOn => {
  client.rpc.mockImplementation((name, args) => Promise.resolve({
    data: name === 'preview_order_item_recovery'
      ? { ...preview, line_index: args.p_line_index, replacement_id: args.p_replacement_id }
      : null,
    error: null,
  }));
  render(<MovingTicket moveOn={moveOn} />);
  fireEvent.click(screen.getByRole('button', { name: 'Item unavailable' }));
  await screen.findByRole('option', { name: /Orange/ });
  if (moveOn === 'line') fireEvent.change(screen.getByLabelText('Unavailable line'), { target: { value: '1' } });
  if (moveOn === 'choice') fireEvent.change(screen.getByLabelText('Suggested replacement'), { target: { value: 'orange' } });
  if (moveOn === 'close') fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByTestId('ticket-lane')).toHaveAttribute('data-lane', '1');
  if (moveOn === 'close') {
    expect(screen.getByRole('button', { name: 'Item unavailable' })).toBeInTheDocument();
    expect(sessionStorage.getItem('sharmeats.item-request-draft.ticket')).toBeNull();
  } else {
    await screen.findByRole('option', { name: /Orange/ });
    expect(screen.getByLabelText('Unavailable line')).toHaveValue(moveOn === 'line' ? '1' : '0');
    expect(screen.getByLabelText('Suggested replacement')).toHaveValue(moveOn === 'choice' ? 'orange' : '');
    if (moveOn === 'choice') await waitFor(() => expect(send()).toBeEnabled());
    else expect(send()).toBeDisabled();
  }
  expect(client.rpc.mock.calls.map(([name]) => name)).not.toContain('propose_reviewed_order_item_recovery');
});
