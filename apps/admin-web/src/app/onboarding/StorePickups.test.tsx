// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StorePickup } from '@/lib/storePickups';
import { StorePickups } from './StorePickups';

const api = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc: api.rpc }) }));

const draft: StorePickup = {
  name: 'Sharm Eats Market', restaurant_id: 'site1', slug: 'sharm-eats-market-naama', zone: 'naama', vertical_id: 'grocery',
  onboarding_status: 'draft', is_active: false, is_open: false, registered: false, registration_current: false,
  site_type: null, operator_profile_id: null, proof_reference: null, address: null, phone: null, lat: null, lng: null,
};
const other = { ...draft, restaurant_id: 'site2', slug: 'sharm-eats-market-old-market', zone: 'old_market' };
const submitted: StorePickup = {
  ...draft, registered: true, registration_current: true, onboarding_status: 'submitted', site_type: 'partner',
  operator_profile_id: 'profile1', proof_reference: 'Record 234', address: 'Unit 12, Example Street', phone: '+201000000000', lat: 27.91, lng: 34.32,
};
const onSaved = vi.fn(async () => {});
const operator = { operator_profile_id: 'profile1', name: 'Verified Operator' };
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => screen.getByRole('button', { name: 'Submit pickup for review' }) as HTMLButtonElement;
const find = () => fireEvent.click(screen.getByRole('button', { name: 'Find operator' }));

beforeEach(() => {
  api.rpc.mockReset().mockImplementation(async (name: string) => {
    if (name === 'admin_store_operator') return { data: [operator] };
    if (name === 'admin_register_store_pickup') return { data: 'site2' };
    return { data: null };
  });
  api.toast.mockReset();
  onSaved.mockClear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function complete() {
  render(<StorePickups sites={[draft, other]} services={[]} onSaved={onSaved} />);
  expect(screen.queryByLabelText('Latitude')).toBeNull();
  change('Brand and zone', 'site2');
  expect((screen.getByLabelText('Latitude') as HTMLInputElement).value).toBe('');
  expect(submit().disabled).toBe(true);
  change('Operator’s verified email or mobile', ' operator@example.invalid ');
  find();
  await screen.findByText('Verified Operator');
  change('Site operator', 'partner');
  change('Site mobile number', '01000000000');
  change('Pickup street address', '  Unit 12, Example Street ');
  change('Latitude', '27.91');
  change('Longitude', '34.32');
  change('Proof of site and operator authorization', 'Record 234');
}

it('confirms one verified manager and the exact branch before submitting an inactive site, with no publication call', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  await complete();
  fireEvent.click(submit());
  expect(confirm.mock.calls[0][0]).toContain('Sharm Eats Market · Old Market');
  expect(confirm.mock.calls[0][0]).toContain('Verified Operator (profile1) manager access');
  expect(api.rpc.mock.calls).toEqual([['admin_store_operator', { p_contact: 'operator@example.invalid' }]]);
  fireEvent.click(submit());
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(api.rpc.mock.calls.slice(1)).toEqual([['admin_register_store_pickup', {
    p_restaurant_id: 'site2', p_operator_profile_id: 'profile1', p_site_type: 'partner', p_proof_reference: 'Record 234',
    p_lat: 27.91, p_lng: 34.32, p_address: 'Unit 12, Example Street', p_phone: '01000000000',
  }]]);
  expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('inactive and closed'), 'success');
  expect(screen.queryByText('Submit pickup for review')).toBeNull();
});

it('invalidates the match when contact changes and clears site data when switching same-brand branches', async () => {
  await complete();
  change('Operator’s verified email or mobile', '01000000000');
  expect(submit().disabled).toBe(true);
  expect(screen.queryByText('Verified Operator')).toBeNull();
  api.rpc.mockResolvedValueOnce({ data: [] });
  find();
  await screen.findByText(/No unique eligible/);
  expect(submit().disabled).toBe(true);
  change('Brand and zone', 'site1');
  expect((screen.getByLabelText('Pickup street address') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Operator’s verified email or mobile') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Site operator') as HTMLSelectElement).value).toBe('');
});

it('reports a zone mismatch safely and refreshes the private record without assuming success', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await complete();
  api.rpc.mockResolvedValueOnce({ error: { message: 'PICKUP_ZONE_MISMATCH sensitive error details' } });
  fireEvent.click(submit());
  expect((await screen.findByRole('alert')).textContent).toMatch(/^The pin is in a different zone/);
  expect(screen.queryByText(/sensitive error/)).toBeNull();
  expect(api.toast).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenCalledOnce();
});

it('never sends a missing pin or an incomplete authorization record', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await complete();
  change('Latitude', '0');
  fireEvent.click(submit());
  expect(await screen.findByText(/Enter both coordinates/)).toBeTruthy();
  change('Latitude', '27.91');
  change('Proof of site and operator authorization', '       ');
  fireEvent.click(submit());
  expect(await screen.findByText(/Enter a proof reference/)).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  expect(api.rpc).toHaveBeenCalledTimes(1);
});

it('never registers an open, active, submitted or previously registered branch', () => {
  for (const site of [{ ...draft, is_active: true }, { ...draft, is_open: true }, { ...draft, onboarding_status: 'submitted' },
    { ...submitted, onboarding_status: 'draft' }, { ...submitted, registration_current: false }, { ...submitted, is_active: true }]) {
    render(<StorePickups sites={[site]} services={[]} onSaved={onSaved} />);
    change('Brand and zone', 'site1');
    expect(screen.queryByText('Submit pickup for review')).toBeNull();
    expect(screen.queryByText('Add company payout details')).toBeNull();
    cleanup();
  }
  expect(api.rpc).not.toHaveBeenCalled();
});

it('shows a company payout form only when this exact registered branch lacks a payout', async () => {
  api.rpc.mockResolvedValueOnce({ data: { payout_ready: false } }).mockResolvedValueOnce({ data: { payout_ready: true } });
  render(<StorePickups sites={[submitted, { ...submitted, ...other, registered: true, registration_current: true, onboarding_status: 'rejected' }]} services={[]} onSaved={onSaved} />);
  expect(api.rpc).not.toHaveBeenCalled();
  change('Brand and zone', 'site1');
  await screen.findByText('Add company payout details');
  expect(api.rpc).toHaveBeenCalledWith('partner_onboarding_checklist', { p_restaurant_id: 'site1' });
  change('Brand and zone', 'site2');
  await waitFor(() => expect(api.rpc).toHaveBeenCalledWith('partner_onboarding_checklist', { p_restaurant_id: 'site2' }));
  expect(screen.queryByText('Add company payout details')).toBeNull();
});
