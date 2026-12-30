// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OnboardingQueuePage from './page';

const state = vi.hoisted(() => ({ papers: false as boolean | null, docs: [] as unknown[], applicantFails: false, rpc: vi.fn() }));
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
  Object.assign(state, { papers: false, docs: [], applicantFails: false });
  state.rpc.mockReset();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'admin_onboarding_queue') return { data: [{ id: 'shop', name: 'Fixture Grill', zone: 'naama', phone: '01000000000', created_at: '2026-12-30T10:00:00Z', onboarding_status: 'submitted', onboarding_rejection_reason: null, commission_pct: 15 }], error: null };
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
