// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RidersPage from './page';
import { nextForRider } from './nextForRider';

const { rpc, createRider, newLogin } = vi.hoisted(() => ({ rpc: vi.fn(), createRider: vi.fn(), newLogin: vi.fn() }));
const roster = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/adminAccounts', async load => ({ ...await load<object>(), createRider, newLogin }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
  from: () => { const query = { select: () => query, eq: () => query, order: async () => ({ data: roster.rows, error: null }), single: async () => ({ data: { role: 'admin', display_name: 'Fixture admin' } }) }; return query; },
}) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockReset(); roster.rows = []; createRider.mockReset(); newLogin.mockReset(); toast.toast.mockReset(); });

const TOKEN = 'a1b2'.repeat(10);
it('goes from accepting a driver to a message ready to send, in one press', async () => {
  let app = { application_id: 'a1', full_name: 'Fixture Rider', phone: '+201000000000', area: 'naama', vehicle: 'scooter', status: 'contacted', created_at: '2026-01-01T00:00:00Z', reviewed_at: null, provisioned_driver_id: null as string | null, matching_driver_id: null as string | null, public_state: 'contacted', total_count: 1 };
  rpc.mockImplementation(async (name: string) => {
    if (name === 'admin_rider_applications') return { data: [app], error: null };
    if (name === 'admin_review_rider_application') app = { ...app, status: 'approved', public_state: 'approved' };
    if (name === 'admin_link_rider_application') app = { ...app, provisioned_driver_id: 'd1', matching_driver_id: 'd1', public_state: 'onboarding' };
    return { data: null, error: null };
  });
  createRider.mockResolvedValue({ ok: true, driverId: 'd1', email: '01000000000@sharmeats.com', linkToken: TOKEN });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<RidersPage />);
  const card = () => within(screen.getByRole('article'));
  fireEvent.click(await screen.findByRole('button', { name: 'Met them in person' }));
  fireEvent.click(card().getByRole('button', { name: 'Accept driver' }));

  const send = await screen.findByRole('link', { name: 'Send in Arabic' });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(createRider).toHaveBeenCalledTimes(1);
  expect(createRider.mock.calls[0][1]).toMatchObject({ name: 'Fixture Rider', phone: '+201000000000', vehicle: 'scooter' });
  const chat = new URL(send.getAttribute('href')!);
  expect(chat.origin + chat.pathname).toBe('https://wa.me/201000000000');
  expect(chat.searchParams.get('text')).toContain(`https://sharmeats.com/start/?lang=ar#driver=${TOKEN}`);
  expect(rpc).toHaveBeenCalledWith('admin_link_rider_application', { p_application_id: 'a1', p_driver_id: 'd1' });
  await waitFor(() => expect(card().getByText(/^Login made/)).toBeTruthy());

  // Standing next to the driver: the login itself, once.
  newLogin.mockResolvedValue({ ok: true, email: '01000000000@sharmeats.com', password: 'fixture-only' });
  fireEvent.click(screen.getByRole('button', { name: 'They are with me: show the login here' }));
  expect(await screen.findByText('fixture-only')).toBeTruthy();
  expect(newLogin).toHaveBeenCalledWith(expect.anything(), { kind: 'driver', recordId: 'd1' }, 'show');
  expect(screen.queryByRole('link', { name: 'Send in Arabic' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('fixture-only')).toBeNull();
});

const driver = (id: string, name: string, more = {}) => ({ id, name, phone: '+201000000001', vehicle: 'scooter', plate: 'AB 1', is_verified: false, is_active: true, status: 'offline', last_ping_at: null, ...more });
/** Answers the page's reads, and the given calls with the given data or refusal. */
const answer = (calls: Record<string, unknown>, removed: string[] = []) => rpc.mockImplementation(async (name: string) => {
  if (name === 'admin_removed_partners') return { data: removed, error: null };
  if (name === 'admin_rider_applications' || name === 'admin_rider_readiness' || name === 'admin_login_status') return { data: [], error: null };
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

it('makes a new link, warns only someone who can sign in now, and can cancel it', async () => {
  roster.rows = [driver('d1', 'Fixture One')];
  const login = { record_id: 'd1', profile_id: 'p1', signed_in_at: null as string | null, link_state: null as string | null, link_expires_at: null };
  answer({ admin_cancel_login_link: true });
  const read = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (name: string, args: unknown) => name === 'admin_login_status' ? { data: [{ ...login }], error: null }
    : name === 'admin_rider_readiness' ? { data: [{ driver_id: 'd1', login_ok: true, documents_ok: false, documents: {} }], error: null } : read(name, args));
  newLogin.mockImplementation(async () => { login.link_state = 'sent'; return { ok: true, email: 'x@sharmeats.com', linkToken: TOKEN }; });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<RidersPage />);
  expect(await screen.findByText('Never signed in. Send them a login link.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New login link for Fixture One' }));
  expect(await screen.findByRole('link', { name: 'Send in English' })).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel the login link of Fixture One' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_cancel_login_link', { p_profile_id: 'p1' }));
  expect(screen.queryByRole('link', { name: 'Send in English' })).toBeNull();
  cleanup();

  login.signed_in_at = '2026-01-01T00:00:00Z'; login.link_state = 'used';
  render(<RidersPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'New login link for Fixture One' }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('old password stops working'));
  expect(newLogin).toHaveBeenCalledTimes(1);
});

it('says the one next step for each driver', () => {
  const login = { record_id: 'd1', profile_id: 'p1', signed_in_at: '2026-01-01T00:00:00Z', link_state: 'used' as const, link_expires_at: null };
  const base = { is_active: true, is_verified: false, last_ping_at: null, login };
  const papers = (status: 'approved' | 'pending' | 'rejected', ok = false) => ({ driver_id: 'd1', login_ok: true, documents_ok: ok, documents: { national_id: status, driving_license: 'approved' as const, vehicle_reg: 'approved' as const } });
  expect(nextForRider({ ...base, is_active: false })).toBe('Switched off.');
  expect(nextForRider({ ...base, login: { ...login, link_state: 'opened' } })).toMatch(/^Not signed in/);
  expect(nextForRider(base)).toBe('Before their first delivery they still send: National ID, Driving licence, Vehicle registration.');
  expect(nextForRider({ ...base, readiness: papers('rejected') })).toBe('Before their first delivery they still send: National ID.');
  expect(nextForRider({ ...base, readiness: papers('pending') })).toBe('Waiting for you: check their documents.');
  expect(nextForRider({ ...base, readiness: papers('approved', true) })).toBe('Waiting for you: press Approve.');
  expect(nextForRider({ ...base, is_verified: true, readiness: papers('approved', true) })).toBe('Approved. They have not gone online yet.');
  expect(nextForRider({ ...base, is_verified: true, last_ping_at: '2026-01-02T00:00:00Z', readiness: papers('approved', true) })).toBe('Ready to work.');
});

it('limits a selected rider to their own record and document link', async () => {
  window.history.replaceState(null, '', '/riders/?driver=d2');
  try {
    roster.rows = [driver('d1', 'Other rider'), driver('d2', 'Selected rider')];
    answer({});
    render(<RidersPage />);
    expect(await screen.findByText('Selected rider')).toBeTruthy();
    expect(screen.queryByText('Other rider')).toBeNull();
    expect(screen.getByRole('link', { name: 'Review documents' }).getAttribute('href')).toBe('/kyc?driver=d2');
    expect(screen.queryByText('Generate login')).toBeNull();
  } finally {
    window.history.replaceState(null, '', '/riders/');
  }
});
