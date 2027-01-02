// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REJECT_REASONS, savedReason } from '@/lib/documentReview';
import DocumentReviewPage from './page';

type Doc = Record<string, unknown> & { id: string; status: string };
const state = vi.hoisted(() => ({
  docs: [] as unknown[], riders: [] as unknown[], venues: [] as unknown[], checklist: {} as Record<string, unknown>,
  signed: [] as string[][], unsigned: '', reuseUrl: false, failDocs: false, rpc: vi.fn(),
}));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../Toast', () => ({ useToast: () => toast }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }) },
    rpc: state.rpc,
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => { state.signed.push(paths); return { data: paths.map(path => ({ path, signedUrl: path === state.unsigned ? null : `https://files.invalid/${path}?n=${state.reuseUrl ? 1 : state.signed.length}` })) }; } }) },
    from: (table: string) => {
      const answer = () => table === 'kyc_documents'
        ? { data: state.failDocs ? null : state.docs, error: state.failDocs ? { message: 'denied' } : null }
        : { data: table === 'drivers' ? state.riders : state.venues, error: null };
      const query = {
        select: () => query, eq: () => query, order: () => query, limit: async () => answer(), in: async () => answer(),
        single: async () => ({ data: { role: 'admin', display_name: 'Fixture admin' } }),
      };
      return query;
    },
  }),
}));

const paper = (type: 'driver' | 'restaurant', subject: string, doc: string, over: Partial<Doc> = {}): Doc => ({
  id: `${subject}-${doc}`, subject_type: type, subject_id: subject, doc_type: doc, storage_path: `${subject}/${doc}.jpg`,
  status: 'pending', review_note: null, created_at: '2026-12-30T10:00:00Z', ...over,
});
const openPhotos = () => screen.getAllByRole('img').forEach(photo => fireEvent.load(photo));

beforeEach(() => {
  Object.assign(state, { docs: [], riders: [], venues: [], checklist: {}, signed: [], unsigned: '', reuseUrl: false, failDocs: false });
  state.rpc.mockReset();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    const docs = state.docs as Doc[];
    if (name === 'review_kyc_document') {
      state.docs = docs.map(d => d.id === args.p_document_id ? { ...d, status: args.p_approve ? 'approved' : 'rejected', review_note: args.p_note } : d);
      return { data: null, error: null };
    }
    if (name === 'admin_kyc_page') {
      if (state.failDocs) return { data: null, error: { message: 'denied' } };
      const items = [
        ...(state.riders as Doc[]).map(d => ({ kind: 'driver', id: d.id, documents: docs.filter(p => p.subject_id === d.id),
          rider: { ...d, login_ok: true, documents_ok: docs.length === 3 && docs.every(doc => doc.status === 'approved') } })),
        ...(state.venues as Doc[]).map(v => ({ kind: 'restaurant', id: v.id, documents: docs.filter(p => p.subject_id === v.id),
          venue: { shown: false, claim: null, ...v, review: {
            id: v.id, checklist: { terms_accepted: true, payout_ready: true, login_ready: true, location_set: true, visible: false, priced_items: 1,
              docs_required: true, ...state.checklist, docs_approved: docs.filter(d => d.subject_id === v.id && d.status === 'approved').length },
            applicant: { name: 'Fixture Owner', role: 'owner', email: 'owner@example.invalid', mobile: null, phone: '01000000000', payout_holder: 'Fixture Owner', checked_in_person: false, same_name: [] },
          } } })),
      ].filter(item => !args.p_kind || (item.id === args.p_id && item.kind === args.p_kind));
      return { data: { total: items.length, waiting: items.length, items }, error: null };
    }
    if (name === 'admin_partner_contact') return { data: '+201000000000', error: null };
    return { data: null, error: null };
  });
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/kyc/'); vi.restoreAllMocks(); toast.toast.mockReset(); });

it('takes a rider from three photos to approved on one screen, one confirmed step at a time', async () => {
  state.docs = ['national_id', 'driving_license', 'vehicle_reg'].map(d => paper('driver', 'rider', d));
  state.riders = [{ id: 'rider', name: 'Fixture Rider', phone: '+201000000000', vehicle: 'motorbike', plate: '123', is_verified: false, is_active: true, last_ping_at: null }];
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<DocumentReviewPage />);
  const card = within(await screen.findByRole('article', { name: 'Fixture Rider' }));
  expect(card.getByText('+201000000000 · motorbike · plate 123')).toBeTruthy();
  const last = () => card.getByRole('button', { name: 'Approve this rider' }) as HTMLButtonElement;
  expect(last().disabled).toBe(true);
  // A photo nobody has seen can't be approved.
  expect((card.getAllByRole('button', { name: 'Approve' })[0] as HTMLButtonElement).disabled).toBe(true);
  openPhotos();
  for (const left of [2, 1, 0]) {
    fireEvent.click(card.getAllByRole('button', { name: 'Approve' })[0]);
    await waitFor(() => expect(card.queryAllByRole('button', { name: 'Approve' })).toHaveLength(left));
    await waitFor(() => expect(last().textContent).toBe('Approve this rider'));
  }
  // The photos kept their links, so nothing had to download again.
  expect(state.signed).toHaveLength(1);
  await waitFor(() => expect(last().disabled).toBe(false));
  expect(state.rpc.mock.calls.some(([name]) => name === 'admin_set_driver_state')).toBe(false);
  fireEvent.click(last());
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('admin_set_driver_state', { p_driver_id: 'rider', p_verified: true, p_active: true }));
  expect(await screen.findByText('Tell Fixture Rider on WhatsApp')).toBeTruthy();
});

it('hides a replaced photo and says what is missing before a restaurant can go live', async () => {
  state.docs = [
    paper('restaurant', 'shop', 'tax_card', { id: 'old' }),
    paper('restaurant', 'shop', 'tax_card', { id: 'new', status: 'approved', created_at: '2026-12-30T10:00:20Z' }),
    paper('restaurant', 'shop', 'commercial_reg', { status: 'approved' }), paper('restaurant', 'shop', 'food_license', { status: 'approved' }),
  ];
  state.venues = [{ id: 'shop', name: 'Fixture Grill', zone: 'naama_bay', address: '12 King Street', phone: null, onboarding_status: 'submitted', is_active: false }];
  state.checklist = { payout_ready: false };
  render(<DocumentReviewPage />);
  const card = within(await screen.findByRole('article', { name: 'Fixture Grill' }));
  expect(card.queryByRole('button', { name: 'Reject' })).toBeNull();
  expect(card.getByText('Still missing: payout details from the owner.')).toBeTruthy();
  expect(card.getByText(/Only 1 dish has a price/)).toBeTruthy();
  expect((card.getByRole('button', { name: 'Approve and publish closed' }) as HTMLButtonElement).disabled).toBe(true);
});

it('refuses with one press and a reason in both languages', async () => {
  state.docs = [paper('restaurant', 'shop', 'tax_card')];
  state.venues = [{ id: 'shop', name: 'Fixture Grill', zone: null, address: null, phone: null, onboarding_status: 'submitted', is_active: false }];
  render(<DocumentReviewPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
  expect((screen.getByRole('button', { name: 'Send this reason' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Or write it yourself/), { target: { value: 'no' } });
  expect((screen.getByRole('button', { name: 'Send this reason' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Not clear' }));
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('review_kyc_document', { p_document_id: 'shop-tax_card', p_approve: false, p_note: savedReason(REJECT_REASONS[0]) }));
  const link = await screen.findByRole('link', { name: 'Arabic message' });
  expect(decodeURIComponent(link.getAttribute('href')!)).toContain(REJECT_REASONS[0].ar);
});

it('never reports an empty queue when the documents could not be read', async () => {
  state.failDocs = true;
  render(<DocumentReviewPage />);
  expect((await screen.findByRole('alert')).textContent).toContain('Could not verify the documents');
  expect(screen.queryByText('Nothing is waiting for you.')).toBeNull();
});

function approvedVenue() {
  state.docs = ['commercial_reg', 'tax_card', 'food_license'].map(d => paper('restaurant', 'shop', d, { status: 'approved' }));
  state.venues = [{ id: 'shop', name: 'Fixture Grill', onboarding_status: 'submitted', is_active: false }];
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<DocumentReviewPage />);
}

it('holds publication until all current approved photos open and retries even an identical signed URL', async () => {
  state.reuseUrl = true;
  approvedVenue();
  const publish = await screen.findByRole('button', { name: 'Approve and publish closed' }) as HTMLButtonElement;
  const tax = screen.getByRole('img', { name: 'Tax card' });
  expect(publish.disabled).toBe(true);
  openPhotos();
  expect(publish.disabled).toBe(false);
  fireEvent.error(tax);
  expect(publish.disabled).toBe(true);
  expect(screen.queryByText(/Everything is in/)).toBeNull();
  expect(screen.getByText(/Refresh.*photo/i)).toBeTruthy();
  fireEvent.click(publish);
  expect(window.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.getByRole('img', { name: 'Tax card' })).not.toBe(tax));
  expect(publish.disabled).toBe(true);
  openPhotos();
  expect(publish.disabled).toBe(false);
  fireEvent.click(publish);
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('approve_restaurant', { p_restaurant_id: 'shop', p_decision: 'approve', p_reason: null }));
});

it('requires a signed link for the current photo only and ignores a superseded file', async () => {
  state.unsigned = 'shop/tax_card.jpg';
  approvedVenue();
  const publish = await screen.findByRole('button', { name: 'Approve and publish closed' }) as HTMLButtonElement;
  openPhotos();
  expect(publish.disabled).toBe(true);
  expect(screen.getByText(/Refresh.*photo/i)).toBeTruthy();
  state.docs.push(paper('restaurant', 'shop', 'tax_card', {
    id: 'replacement', status: 'approved', storage_path: 'shop/replacement.jpg', created_at: '2026-12-30T12:00:00Z',
  }));
  fireEvent.click(screen.getByRole('button', { name: /Photo did not open/ }));
  await screen.findByRole('img', { name: 'Tax card' });
  expect(state.signed.at(-1)).not.toContain(state.unsigned);
  expect(publish.disabled).toBe(true);
  openPhotos();
  expect(publish.disabled).toBe(false);
});

it('approves a restaurant that sent one extra paper, without the other two, and says who is asking', async () => {
  state.checklist = { docs_required: false };
  state.docs = [paper('restaurant', 'shop', 'tax_card')];
  state.venues = [{ id: 'shop', name: 'Fixture Grill', onboarding_status: 'submitted', is_active: false }];
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<DocumentReviewPage />);
  const publish = await screen.findByRole('button', { name: 'Approve and publish closed' }) as HTMLButtonElement;
  expect(screen.getAllByText(/not sent, and not needed/)).toHaveLength(2);
  expect(screen.getByText(/Asking: Fixture Owner · owner · 01000000000/)).toBeTruthy();
  expect(publish.disabled).toBe(false);
  fireEvent.click(publish);
  expect(confirm.mock.calls[0][0]).toContain('Call it and ask if this person runs the restaurant.');
  await waitFor(() => expect(state.rpc).toHaveBeenCalledWith('approve_restaurant', { p_restaurant_id: 'shop', p_decision: 'approve', p_reason: null }));
});

it.each([true, false])('keeps a listed closed restaurant pending after its last photo (claim %s)', async claim => {
  state.docs = ['commercial_reg', 'tax_card', 'food_license'].map(d => paper('restaurant', 'shop', d, { status: 'approved' }));
  state.venues = [{ id: 'shop', name: 'Fixture Grill', onboarding_status: claim ? 'live' : 'submitted', is_active: true, shown: true,
    claim: claim ? { contact_name: 'Mona', contact_phone: '123', claimant_role: 'owner' } : null }];
  render(<DocumentReviewPage />);
  expect(await screen.findByText('Listed closed · approval pending')).toBeTruthy();
  expect(screen.getByRole('link', { name: claim ? 'Restaurant claims' : 'Onboarding' }).getAttribute('href'))
    .toBe(claim ? '/claims?restaurant=shop' : '/onboarding?restaurant=shop');
  expect(screen.queryByText(/approved and visible/)).toBeNull();
  expect(screen.queryByText('Approve and publish closed')).toBeNull();
});

it('distinguishes actual approval from a failed visibility check', async () => {
  state.docs = ['shop', 'other'].map(id => paper('restaurant', id, 'tax_card', { status: 'approved' }));
  state.venues = [{ id: 'shop', name: 'Approved', onboarding_status: 'approved', is_active: true },
    { id: 'other', name: 'Uncertain', onboarding_status: 'approved', is_active: true, shown: null }];
  window.history.replaceState(null, '', '/kyc/?tab=all');
  render(<DocumentReviewPage />);
  expect(await screen.findByText(/Could not check the last step/)).toBeTruthy();
  expect(screen.getAllByText(/approved and visible/)).toHaveLength(1);
});

it('opens one applicant by subject and reports a missing record', async () => {
  window.history.replaceState(null, '', '/kyc/?driver=rider');
  state.riders = [{ id: 'rider', name: 'Driver One' }, { id: 'second', name: 'Driver Two' }];
  state.docs = ['rider', 'second'].map(id => paper('driver', id, 'national_id'));
  render(<DocumentReviewPage />);
  await screen.findByRole('article', { name: 'Driver One' });
  expect(screen.queryByRole('article', { name: 'Driver Two' })).toBeNull();
  expect(state.signed[0]).toEqual(['rider/national_id.jpg']);
  cleanup();
  window.history.replaceState(null, '', '/kyc/?restaurant=rider');
  render(<DocumentReviewPage />);
  expect(await screen.findByText(/No current documents/)).toBeTruthy();
});
