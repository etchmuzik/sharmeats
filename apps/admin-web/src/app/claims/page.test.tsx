// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RestaurantClaimsPage from './page';

const state = vi.hoisted(() => ({ rpc: vi.fn(), router: { replace: vi.fn() }, toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => state.router }));
vi.mock('../Toast', () => ({ useToast: () => state }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc: state.rpc,
  auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
  from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin' } }) }) }) }),
}) }));

const claim = {
  restaurant_id: 'shop', claim_id: 'claim', restaurant_name: 'Grill', status: 'pending', restaurant_is_active: true,
  created_at: '2027-01-02T00:00:00Z', contact_name: 'Owner', claimant_role: 'owner', contact_phone: '01000000000',
  review: { verified: true, payout_ready: true, account_ready: true, priced_menu: true, docs_required: false, docs: {} },
};
beforeEach(() => { window.history.replaceState(null, '', '/claims/?restaurant=shop'); });
afterEach(() => { cleanup(); state.rpc.mockReset(); window.history.replaceState(null, '', '/claims/'); });

it.each([true, false])('targets an exact restaurant and respects its shown-closed state (%s)', async shown => {
  state.rpc.mockImplementation(async name => ({ data: name === 'admin_claims_page'
    ? { total: 1, items: [{ ...claim, shown }] } : [], error: null }));
  render(<RestaurantClaimsPage />);
  expect((await screen.findByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(!shown);
  expect(state.rpc).toHaveBeenCalledWith('admin_claims_page', { p_page: 0, p_status: 'pending', p_restaurant_id: 'shop' });
  fireEvent.click(screen.getByRole('button', { name: 'Rejected' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});

it('keeps a failed visibility check unresolved', async () => {
  state.rpc.mockResolvedValue({ data: { total: 1, items: [claim] }, error: null });
  render(<RestaurantClaimsPage />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('No claims here.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});
