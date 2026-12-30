import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MyClaim } from '@/lib/claims';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { PapersCard } from './BusinessPapers';
import { ClaimEvidence } from './ClaimEvidence';

const api = vi.hoisted(() => ({ rpc: vi.fn(), upload: vi.fn(), docs: [] as unknown[], fails: false }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc: api.rpc }) }));
vi.mock('@/lib/kyc', async (original) => ({
  ...await original<typeof import('@/lib/kyc')>(),
  listMyKycDocuments: async () => { if (api.fails) throw new Error('offline'); return api.docs; },
  uploadKycDocument: api.upload,
}));

const doc = (doc_type: string, status: string, over = {}) => ({ id: doc_type + status, doc_type, status, review_note: null, created_at: '2026-12-30T10:00:00Z', ...over });
let required: boolean | undefined;
let verified = true;
beforeEach(() => {
  localStorage.clear();
  Object.assign(api, { docs: [], fails: false });
  api.upload.mockReset();
  required = false;
  verified = true;
  api.rpc.mockReset();
  api.rpc.mockImplementation(async (name: string) => name === 'claim_review_status'
    ? { data: { verified, account_ready: true, payout_ready: false, docs: {}, docs_required: required }, error: null }
    : { data: { docs_required: required }, error: null });
});
const card = () => render(<MerchantLanguageProvider><PapersCard restaurantId="r1" /></MerchantLanguageProvider>);

it('lets an open restaurant add its papers later and shows the answer', async () => {
  api.docs = [doc('commercial_reg', 'approved'), doc('tax_card', 'rejected', { review_note: 'الصورة مش واضحة\nThe photo is not clear' })];
  api.upload.mockImplementationOnce(async () => { api.docs = [...api.docs, doc('food_license', 'pending')]; });
  card();
  expect(await screen.findByText('Business papers (1/3 approved)')).toBeVisible();
  expect(screen.getByText(/You can take orders in the meantime/)).toBeVisible();
  expect(screen.getByText(/The photo is not clear/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Upload'), { target: { files: [new File(['x'], 'licence.jpg', { type: 'image/jpeg' })] } });
  expect(await screen.findByText(/Food licence · under review/)).toBeVisible();
  expect(api.upload).toHaveBeenCalledWith(expect.anything(), 'r1', 'food_license', expect.any(File));
});

it('says they are needed only while the team asks for them, and offers a retry', async () => {
  required = true;
  api.fails = true;
  card();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  api.fails = false;
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/We need all three to let you open/)).toBeVisible();
});

const claim = () => render(<MerchantLanguageProvider><ClaimEvidence claim={{ claim_id: 'c1', restaurant_id: 'r1' } as MyClaim} /></MerchantLanguageProvider>);

it('puts the payout first for a claim without papers, and keeps the old order with them', async () => {
  const view = claim();
  const later = await screen.findByText('Business papers can come later');
  const holder = screen.getByLabelText('Registered account holder');
  expect(holder.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/Required/)).toBeNull();
  view.unmount();
  required = undefined; // An older database always needs them.
  claim();
  expect(await screen.findByText('Business documents')).toBeVisible();
  expect(screen.getAllByText(/Required/)).toHaveLength(3);
});

it('tells a claimant what happens before the check', async () => {
  verified = false;
  claim();
  expect(await screen.findByText(/We check with the restaurant that you run it/)).toBeVisible();
  await waitFor(() => expect(screen.queryByLabelText('Registered account holder')).toBeNull());
});
