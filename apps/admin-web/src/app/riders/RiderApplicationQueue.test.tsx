// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RiderApplicationQueue, { ACCEPT_CHECKS, acceptReference, type RiderApplication } from './RiderApplicationQueue';

const { rpc, toast } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast }) }));
const fixture: RiderApplication = { application_id:'fixture-1',full_name:'Fixture Rider',phone:'+201000000000',area:'naama',vehicle:'motorbike',status:'new',created_at:'2026-01-01T00:00:00Z',reviewed_at:null,provisioned_driver_id:null,matching_driver_id:null,public_state:'new',total_count:1 };
afterEach(() => { vi.restoreAllMocks(); rpc.mockReset(); toast.mockReset(); });

it('always shows Accept, says what is missing, and saves only what the admin chose', async () => {
  let app: RiderApplication={...fixture,status:'contacted',public_state:'contacted'};
  rpc.mockImplementation(async (name:string,args:Record<string,unknown>) => {
    if (name==='admin_rider_applications') return { data:[app] };
    if (name==='admin_review_rider_application') { app={...app,status:'approved',public_state:'approved'}; return { data:args && null }; }
    throw Error('unexpected call');
  });
  vi.spyOn(window,'confirm').mockReturnValue(true);
  const provision=vi.fn();
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={provision} />);
  try {
    // Visible and pressable before anything is chosen. Pressing it explains, and saves nothing.
    const accept=await screen.findByRole('button',{name:'Accept driver: first choose what you checked'});
    expect((accept as HTMLButtonElement).disabled).toBe(false);
    for (const check of ACCEPT_CHECKS) expect(screen.getByRole('button',{name:check}).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(accept);
    expect(screen.getByRole('alert').textContent).toBe('Choose what you checked first, then accept.');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(rpc.mock.calls.every(([name]) => name==='admin_rider_applications')).toBe(true);

    fireEvent.click(screen.getByRole('button',{name:'Saw their vehicle'}));
    fireEvent.click(screen.getByRole('button',{name:'Spoke to them on the phone'}));
    fireEvent.click(screen.getByRole('button',{name:'Accept driver'}));
    expect(await screen.findByText('Accepted for onboarding')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('admin_review_rider_application',{p_application_id:'fixture-1',p_status:'approved',p_reference:'Spoke to them on the phone; Saw their vehicle'});
    // Accepting opens the filled-in login form; it never makes the login by itself.
    expect(provision).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls.every(([name]) => name==='admin_rider_applications' || name==='admin_review_rider_application')).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Make their login'}));
    expect(provision).toHaveBeenCalledWith(app);
  } finally { view.unmount(); }
});

it('keeps the reference inside what the database accepts', () => {
  expect(acceptReference({ picked:[],other:'  ok ' })).toBe('ok');
  expect(acceptReference({ picked:[...ACCEPT_CHECKS],other:'' }).length).toBeLessThanOrEqual(160);
  expect(ACCEPT_CHECKS.every(check => check.length>=6)).toBe(true);
});

it.each(['new','contacted','needs_info'] as const)('shows every choice for a %s application', async status => {
  rpc.mockResolvedValue({ data:[{ ...fixture,status }] });
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} />);
  try {
    expect(await screen.findByRole('button',{name:/^Accept driver/})).toBeTruthy();
    expect(screen.getByRole('button',{name:'Not accepted'})).toBeTruthy();
  } finally { view.unmount(); }
});

it('never exposes approval controls for a linked rider and keeps failed reads visible', async () => {
  rpc.mockResolvedValueOnce({data:null,error:{message:'Not authorized'}}).mockResolvedValueOnce({data:[{ ...fixture,status:'approved',public_state:'onboarding',matching_driver_id:'driver-1',provisioned_driver_id:'driver-1' }]});
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} />);
  try {
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
    await waitFor(()=>expect(screen.getByText('Driver onboarding')).toBeTruthy());
    expect(screen.queryByRole('button',{name:/^Accept driver/})).toBeNull();
    expect(screen.queryByRole('button',{name:'Link existing rider'})).toBeNull();
    expect(screen.getByRole('link',{name:'check their documents'}).getAttribute('href')).toBe('/kyc');
  } finally { view.unmount(); }
});

it('hands over a message to send when more information is needed, and sends nothing itself', async () => {
  rpc.mockImplementation(async (name:string) => ({ data: name==='admin_rider_applications' ? [fixture] : null }));
  const onResult=vi.fn();
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} onResult={onResult} />);
  try {
    fireEvent.click(await screen.findByRole('button',{name:'Needs information'}));
    await waitFor(()=>expect(onResult).toHaveBeenCalledWith({ who:'Fixture Rider',phone:'+201000000000',message:{ kind:'rider_needs_info' } }));
  } finally { view.unmount(); }
});

it('edits and deletes a request, and asks before erasing it', async () => {
  rpc.mockImplementation(async (name:string) => name==='admin_rider_applications'
    ? { data:[{ ...fixture,status:'approved',public_state:'approved' }] } : { data:{ changed:['phone'],review_again:true } });
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} />);
  try {
    fireEvent.click(await screen.findByRole('button',{name:'Edit the request from Fixture Rider'}));
    fireEvent.change(screen.getByLabelText('Mobile number'),{ target:{ value:'01100000000' } });
    fireEvent.change(screen.getByLabelText('Area'),{ target:{ value:'nabq' } });
    fireEvent.click(screen.getByRole('button',{name:'Save changes'}));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_edit_rider_application',{p_id:'fixture-1',p_name:'Fixture Rider',p_phone:'01100000000',p_area:'nabq',p_vehicle:'motorbike'}));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. Accept this driver again with the new details.','success'));
    const erase=screen.getByRole('button',{name:'Delete the request from Fixture Rider'});
    await waitFor(() => expect((erase as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(erase);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalledWith('admin_delete_rider_application',expect.anything());
    confirm.mockReturnValue(true);
    fireEvent.click(erase);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_delete_rider_application',{p_id:'fixture-1'}));
  } finally { view.unmount(); }
});

it('offers no edit or delete once a request has a driver login', async () => {
  rpc.mockResolvedValue({ data:[{ ...fixture,status:'approved',provisioned_driver_id:'d1',matching_driver_id:'d1',public_state:'onboarding' }] });
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} />);
  try {
    await screen.findByText(/Next: they sign in/);
    expect(screen.queryByRole('button',{name:/^(Edit|Delete) the request/})).toBeNull();
  } finally { view.unmount(); }
});

it('does not link a request to a driver who was deleted', async () => {
  rpc.mockResolvedValue({ data:[{ ...fixture,status:'approved',matching_driver_id:'d9',public_state:'approved' }] });
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} deletedDrivers={new Set(['d9'])} />);
  try {
    expect(await screen.findByText(/belongs to a driver you deleted/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Link existing rider'})).toBeNull();
  } finally { view.unmount(); }
});
