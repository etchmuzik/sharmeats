// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ShiftTools } from './ShiftTools';
import { ScorecardOrders } from '../scorecards/ScorecardOrders';

const { rpc } = vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('@/lib/supabase/client',()=>({createSupabaseBrowserClient:()=>({rpc})}));
const result = (data: unknown) => ({abortSignal:()=>Promise.resolve({ data })});
const lane = { count:0,items:[],oldest:null };
const summary = {
  checked_at:'2027-01-02T08:00:00Z',urgent:{count:1,items:[{id:'o1',code:'A52',title:'Coral'}]},
  delayed:lane,alerts:lane,support:{count:4},approvals:{count:3},
};
const board = {total:0,overdue:0,items:[],staff:[{id:'me',name:'First',admin:true},{id:'other',name:'Next',admin:false}]};
beforeEach(()=>{
  localStorage.clear();
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
  rpc.mockImplementation((name:string)=>result(name==='ops_shift_attention'?summary:name==='ops_handover'?board:[]));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});

it('keeps admin queues private and routes urgent work to the correct order',async()=>{
  render(<ShiftTools actor="me" admin={false} home />);
  fireEvent.click(await screen.findByText('Urgent orders'));
  expect(screen.queryByText('Pending approvals')).toBeNull();
  expect(screen.queryByText('Awaiting reply')).toBeNull();
  expect(screen.getByText('A52').closest('a')?.getAttribute('href')).toBe('#order-o1');
  fireEvent.click(screen.getByText('Hand over'));
  expect(await screen.findByText(/Next action/)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'other'}});
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Check arrival with rider'}});
  rpc.mockReturnValueOnce(result(1));
  fireEvent.click(screen.getByText('Save follow-up'));
  await screen.findByText('Follow-up saved for the next shift.');
  expect(rpc).toHaveBeenCalledWith('save_ops_handover',expect.objectContaining({
    p_subject_id:'o1',p_kind:'order',p_owner_id:'other',p_revision:0,p_close:false,p_next_step:'Check arrival with rider',
  }));
});
it('fails visibly and never converts incomplete totals to empty queues',async()=>{
  rpc.mockReturnValueOnce(result({...summary,support:null}));
  render(<ShiftTools actor="me" admin home />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('Urgent orders')).toBeNull();
  fireEvent.click(screen.getByText('Retry'));
  expect((await screen.findByText('Pending approvals')).closest('a')?.getAttribute('href')).toMatch(/^\/onboarding\/?$/);
  expect(screen.getByText('Awaiting reply').closest('a')?.getAttribute('href')).toMatch(/^\/support\/?$/);
});
it('discards late results on new input, searches closed orders and links matching partners',async()=>{
  const slow=Promise.withResolvers<{data:unknown[]}>();
  rpc.mockReturnValueOnce({abortSignal:()=>slow.promise}).mockReturnValueOnce(result([
    {kind:'order',title:'BOOK',id:'o1',state:'delivered'},
    {kind:'restaurant',title:'Coral',id:'r1'},{kind:'rider',title:'Aly',id:'d1'},
  ]));
  render(<ShiftTools actor="me" admin home={false} />);
  fireEvent.keyDown(window,{ctrlKey:true,key:'k'});
  const query=screen.getByRole('searchbox');
  fireEvent.change(query,{target:{value:'old'}});
  await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(1));
  fireEvent.change(query,{target:{value:'co'}});
  await screen.findByText('Coral');
  await act(async()=>slow.resolve({data:[{kind:'rider',title:'Obsolete',id:'a'}]}));
  expect(screen.queryByText('Obsolete')).toBeNull();
  expect(screen.getByLabelText('History for BOOK')).toBeTruthy();
  expect(screen.getAllByText('Open record').map(a=>a.getAttribute('href'))).toEqual(['/menu/?restaurant=r1','/riders/?driver=d1']);
});
it('preserves the next action across an uncertain write and reuses its request ID',async()=>{
  render(<ShiftTools actor="me" admin home={false} />);
  fireEvent.click(screen.getByText('Shift handover'));
  fireEvent.click(await screen.findByText('New shift task'));
  expect(screen.queryByText(/Next ·/)).toBeNull();
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Check late deliveries'}});
  rpc.mockReturnValueOnce(result(null)).mockReturnValueOnce(result(1));
  fireEvent.click(screen.getByText('Save follow-up'));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Save follow-up'));
  await screen.findByText('Follow-up saved for the next shift.');
  const saves=rpc.mock.calls.filter(([key])=>key==='save_ops_handover');
  expect(saves).toHaveLength(2);
  expect(saves[0][1]).toEqual(saves[1][1]);
});
it('keeps restaurant, period and metric together when opening late deliveries',async()=>{
  rpc.mockReturnValueOnce(result([{id:'o1',code:'OD22',stage:'delivered',placed_at:summary.checked_at,arrival:summary.checked_at}]));
  render(<ScorecardOrders restaurant={{id:'r1',name:'Coral',metric:'late'}} days={7} close={()=>{}}/>);
  expect(await screen.findByLabelText('History for OD22')).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('ops_scorecard_orders',{p_restaurant_id:'r1',p_metric:'late',p_days:7,p_page:0});
  fireEvent.change(screen.getByLabelText('Order filter'),{target:{value:'rejected'}});
  await screen.findByText('No matching orders.');
  expect(screen.queryByLabelText('History for OD22')).toBeNull();
});
