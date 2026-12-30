// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RidersPage from './page';

const { rpc, createRider } = vi.hoisted(() => ({ rpc: vi.fn(), createRider: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/adminAccounts', async load => ({ ...await load<object>(), createRider }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
  from: () => { const query = { select: () => query, eq: () => query, order: async () => ({ data: [], error: null }), single: async () => ({ data: { role: 'admin', display_name: 'Fixture admin' } }) }; return query; },
}) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockReset(); createRider.mockReset(); toast.toast.mockReset(); });

it('goes from accepting a driver to a login to copy, on the same card', async () => {
  let app = { application_id: 'a1', full_name: 'Fixture Rider', phone: '+201000000000', area: 'naama', vehicle: 'scooter', status: 'contacted', created_at: '2026-01-01T00:00:00Z', reviewed_at: null, provisioned_driver_id: null as string | null, matching_driver_id: null as string | null, public_state: 'contacted', total_count: 1 };
  rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_rider_applications') return { data: [app], error: null };
    if (name === 'admin_rider_readiness') return { data: [], error: null };
    if (name === 'admin_review_rider_application') app = { ...app, status: 'approved', public_state: 'approved' };
    if (name === 'admin_link_rider_application') app = { ...app, provisioned_driver_id: 'd1', matching_driver_id: 'd1', public_state: 'onboarding' };
    return { data: null, error: null };
  });
  createRider.mockResolvedValue({ ok: true, driverId: 'd1', email: 'fixture@riders.invalid', password: 'fixture-only' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<RidersPage />);
  const card = () => within(screen.getByRole('article'));
  fireEvent.click(await screen.findByRole('button', { name: 'Met them in person' }));
  fireEvent.click(card().getByRole('button', { name: 'Accept driver' }));

  // The form is on the card, filled in, and the separate Add a rider form is out of the way.
  const make = await card().findByRole('button', { name: 'Make login' });
  expect((card().getByPlaceholderText('Full name') as HTMLInputElement).value).toBe('Fixture Rider');
  expect((card().getByLabelText('Vehicle') as HTMLSelectElement).value).toBe('scooter');
  expect(screen.queryByRole('heading', { name: 'Add a rider' })).toBeNull();
  expect(createRider).not.toHaveBeenCalled();
  await waitFor(() => expect((make as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(make);

  expect(await screen.findByRole('button', { name: 'Copy both' })).toBeTruthy();
  expect(createRider).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('admin_link_rider_application', { p_application_id: 'a1', p_driver_id: 'd1' });
  await waitFor(() => expect(card().getByText(/Next: they sign in to the Driver app/)).toBeTruthy());
  expect(screen.getByRole('heading', { name: 'Add a rider' })).toBeTruthy();
});
