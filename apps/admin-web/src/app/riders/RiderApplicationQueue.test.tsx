// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RiderApplicationQueue, { type RiderApplication } from './RiderApplicationQueue';

const { rpc, toast } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast }) }));
const fixture: RiderApplication = { application_id:'fixture-1',full_name:'Fixture Rider',phone:'+201000000000',area:'naama',vehicle:'motorbike',status:'new',created_at:'2026-01-01T00:00:00Z',reviewed_at:null,provisioned_driver_id:null,matching_driver_id:null,public_state:'new',total_count:1 };
afterEach(() => { vi.restoreAllMocks(); rpc.mockReset(); toast.mockReset(); });

it('requires a verification reference and confirms acceptance separately from issuing a login', async () => {
  let app=fixture;
  rpc.mockImplementation(async (name:string,args:Record<string,unknown>) => {
    if (name==='admin_rider_applications') return { data:[app] };
    if (name==='admin_review_rider_application') { app={...app,status:'approved',public_state:'approved'}; expect(args.p_reference).toBe('phone verified'); return { data:null }; }
    throw Error('unexpected call');
  });
  vi.spyOn(window,'confirm').mockReturnValue(true);
  const provision=vi.fn();
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={provision} />);
  try {
    const accept=await screen.findByRole('button',{name:'Accept for onboarding'});
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox',{name:/Verification reference/}), {target:{value:'phone verified'}});
    fireEvent.click(accept);
    expect(await screen.findByText('Accepted for onboarding')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('admin_review_rider_application',{p_application_id:'fixture-1',p_status:'approved',p_reference:'phone verified'});
    // Accepting opens the filled-in login form; it never makes the login by itself.
    expect(provision).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls.every(([name]) => name==='admin_rider_applications' || name==='admin_review_rider_application')).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Prepare rider login'}));
    expect(provision).toHaveBeenCalledWith(app);
  } finally { view.unmount(); }
});

it('never exposes approval controls for a linked rider and keeps failed reads visible', async () => {
  rpc.mockResolvedValueOnce({data:null,error:{message:'Not authorized'}}).mockResolvedValueOnce({data:[{ ...fixture,status:'approved',public_state:'onboarding',matching_driver_id:'driver-1',provisioned_driver_id:'driver-1' }]});
  const view=render(<RiderApplicationQueue disabled={false} refreshToken={0} onProvision={vi.fn()} />);
  try {
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
    await waitFor(()=>expect(screen.getByText('Driver onboarding')).toBeTruthy());
    expect(screen.queryByRole('button',{name:'Accept for onboarding'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Link existing rider'})).toBeNull();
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
