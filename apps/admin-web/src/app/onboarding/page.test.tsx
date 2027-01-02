// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OnboardingQueuePage from './page';
import type { StorePickup } from '@/lib/storePickups';

const state = vi.hoisted(() => ({ papers: false as boolean | null, docs: [] as unknown[], applicantFails: false, site: null as StorePickup | null, lookupFails: false, independent: false, count: 1, failed: '', rpc: vi.fn() }));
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

function application(id: string, status: unknown) {
  return {
    id, name: state.site?.name ?? 'Fixture Grill', zone: 'naama', phone: '01000000000', created_at: '2026-12-30T10:00:00Z',
    onboarding_status: status, onboarding_rejection_reason: null, commission_pct: 15, logins: [], founding: false,
    docs: {}, menu_files: 1, unused_files: 1,
    review: state.applicantFails ? null : {
      id, checklist: { terms_accepted: true, payout_ready: true, login_ready: true, location_set: true, visible: false, priced_items: 6,
        docs_approved: 0, docs_required: state.papers !== false,
        ...(state.site ? { service: 'grocery', accepts_cash: true, docs_decided: true, required_docs: [], missing_docs: [], fee_gaps: [] } : {}) },
      applicant: { name: 'Mona Owner', role: 'owner', email: 'mona@example.invalid', mobile: null, phone: '01000000000',
        payout_holder: 'Mona Owner', checked_in_person: false, same_name: [{ name: 'Fixture Grill', phone: '069 3600000' }] },
    },
  };
}

beforeEach(() => {
  Object.assign(state, { papers: false, docs: [], applicantFails: false, site: null, lookupFails: false, independent: false, count: 1, failed: '' });
  state.rpc.mockReset();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'admin_store_pickups') return state.lookupFails ? { data: null, error: { message: 'MFA_REQUIRED' } }
      : { data: state.site && !state.independent ? [state.site] : [], error: null };
    if (state.failed === name) return { data: null, error: { message: 'offline' } };
    if (name === 'admin_onboarding_page') {
      const start = Number(args.p_page) * 25;
      const items = Array.from({ length: state.count }, (_, i) => application(state.site?.restaurant_id ?? (i ? 'shop-' + i : 'shop'), args.p_status))
        .filter(item => !args.p_restaurant_id || item.id === args.p_restaurant_id);
      return { data: { total: items.length, items: items.slice(start, start + 25) }, error: null };
    }
    if (name === 'admin_set_restaurant_papers_required') { state.papers = args.p_required as boolean; return { data: null, error: null }; }
    if (name === 'admin_partner_contact') return { data: null, error: null };
    if (name === 'admin_restaurants_missing_papers') return { data: [{ restaurant_id: 'open', name: 'Fixture Cafe', zone: 'naama', phone: null, approved: 1, waiting: 1 }], error: null };
    return { data: [], error: null };
  });
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/onboarding/'); vi.restoreAllMocks(); toast.toast.mockReset(); });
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
  expect(screen.getByRole('link', { name: '1 to review' }).getAttribute('href')).toBe('/kyc?restaurant=open');
  fireEvent.click(button);
  expect(confirm.mock.calls[0][0]).toContain('Mona Owner');
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('approve_restaurant', { p_restaurant_id: 'shop', p_decision: 'approve', p_reason: null }));
});

it('brings the paper rule back with one confirmed switch', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  render(<OnboardingQueuePage />);
  fireEvent.click(await screen.findByText(/Manage invitations/));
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

it.each(['admin_onboarding_page', 'admin_service_readiness', 'admin_restaurants_missing_papers'])('keeps failures visible and retries %s in the selected tab', async failed => {
  render(<OnboardingQueuePage />);
  await approve();
  state.failed = failed;
  fireEvent.click(screen.getByRole('button', { name: 'Rejected' }));
  expect(screen.queryByText('Approve and publish closed')).toBeNull();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByText('Queue is empty.')).toBeNull();
  expect(screen.queryByText('Reject')).toBeNull();
  state.failed = '';
  state.count = 0;
  fireEvent.click(retry);
  expect(await screen.findByText('Queue is empty.')).toBeTruthy();
  expect(state.rpc).toHaveBeenCalledWith('admin_onboarding_page', { p_status: 'rejected', p_page: 0, p_restaurant_id: null });
});

it('ignores a late rejected page after the operator switched back', async () => {
  render(<OnboardingQueuePage />);
  await approve();
  let reply!: (v: unknown) => void;
  state.rpc.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Rejected' }));
  expect(screen.queryByText('Reject')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Submitted' }));
  await approve();
  await act(async () => reply({ data: { total: 0, items: [] }, error: null }));
  expect(screen.getByRole('button', { name: 'Approve and publish closed' })).toBeTruthy();
  expect(screen.queryByText('Queue is empty.')).toBeNull();
});

it.each([1, 25, 50])('uses four RPCs for the initial page of %i applicants including menu counts', async count => {
  state.count = count;
  render(<OnboardingQueuePage />);
  expect((await screen.findAllByText('Approve and publish closed')).length).toBe(Math.min(count, 25));
  expect(state.rpc).toHaveBeenCalledTimes(4);
  expect(screen.getAllByText('Menu files: 1')).toHaveLength(Math.min(count, 25));
  if (count === 50) {
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/26–50 of 50/)).toBeTruthy();
    expect(state.rpc).toHaveBeenCalledTimes(8);
  }
});

it('isolates a mismatched check and disables all its decisions', async () => {
  state.rpc.mockResolvedValueOnce({ data: { total: 2, items: [application('one', 'submitted'), { ...application('one', 'submitted'), id: 'two' }] }, error: null });
  render(<OnboardingQueuePage />);
  expect(await screen.findByText(/Some checks failed/)).toBeTruthy();
  for (const name of ['Approve and publish closed', 'Reject', 'Record signed founding agreement']) {
    const buttons = screen.getAllByRole('button', { name }) as HTMLButtonElement[];
    expect(buttons.map(b => b.disabled)).toEqual([false, true]);
  }
});

it('loads only the targeted record and explains a missing application', async () => {
  window.history.replaceState(null, '', '/onboarding/?restaurant=missing');
  render(<OnboardingQueuePage />);
  expect(await screen.findByText(/no application in this queue/)).toBeTruthy();
  expect(screen.queryByText('Fixture Grill')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All restaurants' }));
  expect((await approve()).disabled).toBe(false);
});

it('leads with focusable review actions and keeps setup collapsed until requested', async () => {
  render(<OnboardingQueuePage />);
  const publish = await approve();
  const manage = screen.getByRole('button', { name: /Manage invitations/ });
  expect(manage.getAttribute('aria-expanded')).toBe('false');
  expect(publish.compareDocumentPosition(manage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Ask for papers again' })).toBeNull();
  for (const name of ['Submitted', 'Rejected', 'Approve and publish closed', 'Reject']) {
    const button = screen.getByRole('button', { name });
    expect(button.classList.contains('min-h-[44px]')).toBe(true);
    button.focus();
    expect(document.activeElement).toBe(button);
  }
  fireEvent.click(manage);
  expect(manage.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Ask for papers again' })).toBeTruthy();
});
