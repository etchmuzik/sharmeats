// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RidersPage from './page';

const { rpc, createRider } = vi.hoisted(() => ({ rpc: vi.fn(), createRider: vi.fn() }));
const roster = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/adminAccounts', async load => ({ ...await load<object>(), createRider }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
  from: () => { const query = { select: () => query, eq: () => query, order: async () => ({ data: roster.rows, error: null }), single: async () => ({ data: { role: 'admin', display_name: 'Fixture admin' } }) }; return query; },
}) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockReset(); roster.rows = []; createRider.mockReset(); toast.toast.mockReset(); });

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

const driver = (id: string, name: string, more = {}) => ({ id, name, phone: '+201000000001', vehicle: 'scooter', plate: 'AB 1', is_verified: false, is_active: true, status: 'offline', last_ping_at: null, ...more });
/** Answers the page's reads, and the given calls with the given data or refusal. */
const answer = (calls: Record<string, unknown>, removed: string[] = []) => rpc.mockImplementation(async (name: string) => {
  if (name === 'admin_removed_partners') return { data: removed, error: null };
  if (name === 'admin_rider_applications' || name === 'admin_rider_readiness') return { data: [], error: null };
  const reply = calls[name];
  return reply instanceof Error ? { data: null, error: { message: reply.message, code: '23514' } } : { data: reply ?? null, error: null };
});

it('edits a driver and says when the approval has to be given again', async () => {
  roster.rows = [driver('d1', 'Fixture One', { is_verified: true })];
  answer({ admin_edit_driver: { changed: ['plate'], approval_removed: true } });
  render(<RidersPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Fixture One' }));
  const form = within(screen.getByRole('form', { name: 'Edit Fixture One' }));
  expect(form.getByText(/removes their approval until you check the documents again/)).toBeTruthy();
  fireEvent.change(form.getByLabelText('Plate number'), { target: { value: 'CD 2' } });
  fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_edit_driver', { p_id: 'd1', p_name: 'Fixture One', p_phone: '+201000000001', p_vehicle: 'scooter', p_plate: 'CD 2' }));
  await waitFor(() => expect(toast.toast).toHaveBeenCalledWith('Saved. Check the details against their documents, then press Approve again.', 'success'));
  expect(screen.queryByRole('form', { name: 'Edit Fixture One' })).toBeNull();
});

it('keeps the form open and says why when an edit is refused', async () => {
  roster.rows = [driver('d1', 'Fixture One')];
  answer({ admin_edit_driver: new Error('RIDER_PHONE_EXISTS') });
  render(<RidersPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Fixture One' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(toast.toast).toHaveBeenCalledWith('Another driver already has this mobile number. Look under deleted drivers too.', 'error'));
  expect(screen.getByRole('form', { name: 'Edit Fixture One' })).toBeTruthy();
});

it('says before deleting whether the driver is erased or hidden, and does nothing on Cancel', async () => {
  roster.rows = [driver('d1', 'Fixture One')];
  const calls = { admin_driver_delete_preview: { live_job: false, cash_egp: 0, keeps_records: false }, admin_delete_driver: { result: 'deleted', login: 'deleted' } };
  answer(calls);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<RidersPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Fixture One' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('erased for good')));
  expect(rpc).not.toHaveBeenCalledWith('admin_delete_driver', expect.anything());
  calls.admin_driver_delete_preview.keeps_records = true;
  calls.admin_delete_driver.result = 'hidden';
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'Delete Fixture One' }));
  await waitFor(() => expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('hidden instead of erased')));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_delete_driver', { p_id: 'd1' }));
  await waitFor(() => expect(toast.toast).toHaveBeenCalledWith('Fixture One was switched off and hidden. Their records are kept.', 'success'));
});

it.each([
  [{ live_job: true, cash_egp: 0, keeps_records: true }, 'This driver has an order right now. Finish it or give it to another driver first.'],
  [{ live_job: false, cash_egp: 250, keeps_records: true }, 'This driver’s cash is not settled. Record it on the Cash page first.'],
])('does not offer to delete a busy driver or one with cash', async (facts, words) => {
  roster.rows = [driver('d1', 'Fixture One')];
  answer({ admin_driver_delete_preview: facts });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<RidersPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Fixture One' }));
  await waitFor(() => expect(toast.toast).toHaveBeenCalledWith(words, 'error'));
  expect(confirm).not.toHaveBeenCalled();
  // Switching off stays possible, after a clear warning.
  fireEvent.click(screen.getByRole('button', { name: 'Switch off' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/order right now|cash not settled/)));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_set_driver_state', { p_driver_id: 'd1', p_verified: null, p_active: false }));
});

it('keeps deleted drivers out of the list and can restore them', async () => {
  roster.rows = [driver('d1', 'Fixture One'), driver('d2', 'Fixture Two', { is_active: false })];
  answer({}, ['d2']);
  render(<RidersPage />);
  expect(await screen.findByRole('heading', { name: 'Riders (1)' })).toBeTruthy();
  expect(screen.queryByText('Fixture Two')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show deleted drivers (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore Fixture Two' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_restore_driver', { p_id: 'd2' }));
});
