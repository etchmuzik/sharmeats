// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OnboardingQueuePage from './page';
import type { StorePickup } from '@/lib/storePickups';

const state = vi.hoisted(() => ({ papers: false as boolean | null, docs: [] as unknown[], applicantFails: false, site: null as StorePickup | null, lookupFails: false, independent: false, rpc: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
    rpc: state.rpc,
    from: (table: string) => {
      const answer = async () => ({ data: table === 'kyc_documents' ? state.docs : [{ restaurant_id: 'shop' }], error: null });
      const query = {
        select: () => query, eq: () => query, in: () => query, gt: () => query,
        then: (done: (value: unknown) => unknown) => answer().then(done),
        single: async () => ({ data: { role: 'admin', display_name: 'Fixture admin' } }),
        maybeSingle: async () => ({ data: state.papers === null ? null : { value: state.papers }, error: null }),
      };
      return query;
    },
  }),
}));

beforeEach(() => {
  Object.assign(state, { papers: false, docs: [], applicantFails: false, site: null, lookupFails: false, independent: false });
  state.rpc.mockReset();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'admin_store_pickups') return state.lookupFails ? { data: null, error: { message: 'MFA_REQUIRED' } }
      : { data: state.site && !state.independent ? [state.site] : [], error: null };
    if (name === 'admin_onboarding_queue' && state.site) return { data: [
      { id: state.site.restaurant_id, name: state.site.name, zone: 'naama', phone: '01000000000', created_at: '2026-12-30T10:00:00Z',
        onboarding_status: args.p_status, onboarding_rejection_reason: null, commission_pct: 15 },
    ], error: null };
    if (name === 'admin_onboarding_queue') return { data: [{ id: 'shop', name: 'Fixture Grill', zone: 'naama', phone: '01000000000', created_at: '2026-12-30T10:00:00Z', onboarding_status: 'submitted', onboarding_rejection_reason: null, commission_pct: 15 }], error: null };
    if (name === 'partner_onboarding_checklist' && state.site) return { data: {
      service: 'grocery', accepts_cash: true, terms_accepted: true, payout_ready: true, login_ready: true, docs_decided: true,
      required_docs: [], missing_docs: [], priced_items: 6, location_set: true, visible: false,
    }, error: null };
    if (name === 'partner_onboarding_checklist') return { data: { terms_accepted: true, payout_ready: true, login_ready: true, location_set: true, visible: false, priced_items: 6, docs_approved: 0, docs_required: state.papers !== false }, error: null };
    if (name === 'admin_partner_applicant') return state.applicantFails ? { data: null, error: { message: 'offline' } }
      : { data: { name: 'Mona Owner', role: 'owner', email: 'mona@example.invalid', mobile: null, phone: '01000000000', payout_holder: 'Mona Owner', checked_in_person: false, same_name: [{ name: 'Fixture Grill', phone: '069 3600000' }] }, error: null };
    if (name === 'admin_set_restaurant_papers_required') { state.papers = args.p_required as boolean; return { data: null, error: null }; }
    if (name === 'admin_partner_contact') return { data: null, error: null };
    if (name === 'admin_restaurants_missing_papers') return { data: [{ restaurant_id: 'open', name: 'Fixture Cafe', zone: 'naama', phone: null, approved: 1, waiting: 1 }], error: null };
    return { data: [], error: null };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); toast.toast.mockReset(); });
const approve = async () => await screen.findByRole('button', { name: 'Approve and publish closed' }) as HTMLButtonElement;

it('shows who is asking and lets the admin approve without papers, after a confirmation', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<OnboardingQueuePage />);
  const button = await approve();
  expect(screen.getByText('Restaurants join without business papers.')).toBeTruthy();
  expect(screen.getByText('Mona Owner · owner · 01000000000 · mona@example.invalid · money goes to Mona Owner')).toBeTruthy();
  expect(screen.getByText(/has the number 069 3600000. Call it/)).toBeTruthy();
  expect(screen.queryByText(/Tax card/)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Review docs' })).toBeNull();
  expect(button.disabled).toBe(false);
  expect(screen.getByText('Open without all papers (1)')).toBeTruthy();
  expect(screen.getByRole('link', { name: '1 to review' }).getAttribute('href')).toBe('/kyc');
  fireEvent.click(button);
  expect(confirm.mock.calls[0][0]).toContain('Mona Owner');
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('approve_restaurant', { p_restaurant_id: 'shop', p_decision: 'approve', p_reason: null }));
});

it('brings the paper rule back with one confirmed switch', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  render(<OnboardingQueuePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Ask for papers again' }));
  expect(state.papers).toBe(false);
  expect(confirm.mock.calls[0][0]).toContain('One that customers already see stays open for orders');
  fireEvent.click(screen.getByRole('button', { name: 'Ask for papers again' }));
  expect(await screen.findByText('Restaurants need three approved papers.')).toBeTruthy();
  expect(await screen.findByText('Still missing: approved documents (0 of 3).')).toBeTruthy();
  expect(screen.getByText('Tax card: missing')).toBeTruthy();
  expect((await approve()).disabled).toBe(true);
});

it('treats a missing setting as papers needed, and never approves an unknown applicant', async () => {
  state.papers = null;
  render(<OnboardingQueuePage />);
  expect(await screen.findByText('Restaurants need three approved papers.')).toBeTruthy();
  cleanup();
  Object.assign(state, { papers: false, applicantFails: true });
  render(<OnboardingQueuePage />);
  expect(await screen.findByText(/Could not load who is asking/)).toBeTruthy();
  expect((await approve()).disabled).toBe(true);
});

const pickup: StorePickup = {
  restaurant_id: 'shop', name: 'Sharm Eats Mart', slug: 'sharm-eats-market-naama', zone: 'naama', vertical_id: 'grocery',
  onboarding_status: 'submitted', is_active: false, is_open: false, registered: true, registration_current: true,
  site_type: 'warehouse', operator_profile_id: 'profile1', proof_reference: 'Proof 123', phone: '+201000000000',
  address: 'Warehouse 4, Example Street', lat: 27.91, lng: 34.32,
};

it('shows site evidence and confirms a specific zone through the ordinary closed publication action', async () => {
  state.site = pickup;
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<OnboardingQueuePage />);
  const button = await approve();
  expect(screen.getByText('Proof 123')).toBeTruthy();
  expect(screen.getByText('Sharm Eats warehouse')).toBeTruthy();
  expect(screen.queryByText('Record signed founding agreement')).toBeNull();
  expect(screen.queryByText(/Standard 15%/)).toBeNull();
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(confirm.mock.calls[0][0]).toContain('Sharm Eats Mart · Naama');
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('approve_restaurant', { p_restaurant_id: 'shop', p_decision: 'approve', p_reason: null }));
  expect(state.rpc).not.toHaveBeenCalledWith('admin_register_store_pickup', expect.anything());
});

it('keeps corrected, current pickup registrations eligible for review in the rejected queue', async () => {
  state.site = { ...pickup, onboarding_status: 'rejected' };
  render(<OnboardingQueuePage />);
  expect((await approve()).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Rejected' }));
  await screen.findByText('Everything is in. Ready to approve.');
  expect((await approve()).disabled).toBe(false);
});

it.each([
  ['unregistered', { registered: false }],
  ['stale', { registration_current: false }],
  ['wrong zone', { zone: 'old_market' }],
  ['open', { is_open: true }],
  ['unavailable', { name: 'Sharm Eats Grocery' }],
] as const)('blocks approval and founding agreement when a pickup is %s', async (reason, changes) => {
  state.site = { ...pickup, ...changes };
  state.lookupFails = reason === 'unavailable';
  render(<OnboardingQueuePage />);
  expect((await approve()).disabled).toBe(true);
  expect(screen.queryByText('Record signed founding agreement')).toBeNull();
  expect(screen.queryByText(/Standard 15%/)).toBeNull();
  expect(screen.queryByText('Everything is in. Ready to approve.')).toBeNull();
});

it('keeps ordinary approval and commission controls for a same-name independent seller with a distinct ID', async () => {
  state.site = pickup;
  state.independent = true;
  render(<OnboardingQueuePage />);
  expect((await approve()).disabled).toBe(false);
  expect(screen.getByText('Record signed founding agreement')).toBeTruthy();
  expect(screen.getByText(/Standard 15%/)).toBeTruthy();
});
