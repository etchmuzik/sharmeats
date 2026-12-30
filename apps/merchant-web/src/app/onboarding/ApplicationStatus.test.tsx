import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { ApplicationStatus } from './ApplicationStatus';

const rpc = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ value: 'owner' }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => {
    const rows = (table: string) => {
      const query = {
        select: () => query, eq: () => query,
        single: async () => ({ data: { onboarding_status: 'submitted' }, error: null }),
        maybeSingle: async () => ({ data: table === 'merchant_staff' ? { staff_role: role.value } : null, error: null }),
      };
      return query;
    };
    return { rpc, from: rows, auth: { signOut: vi.fn(), getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) } };
  },
}));
vi.mock('@/lib/kyc', () => ({
  RESTAURANT_DOC_TYPES: [{ key: 'tax_card', label: 'Tax card', hint: 'البطاقة الضريبية' }],
  listMyKycDocuments: async () => [], uploadKycDocument: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const staff = {
  restaurant_id: 'r1',
  restaurants: { onboarding_status: 'submitted', onboarding_rejection_reason: null, name: 'Fixture' },
};
let payoutReady = false;
let locationSet: boolean | undefined;
beforeEach(() => {
  localStorage.clear();
  payoutReady = false;
  locationSet = undefined;
  role.value = 'owner';
  rpc.mockReset();
  rpc.mockImplementation(async (name: string) => {
    if (name === 'partner_onboarding_checklist') {
      return { data: { terms_accepted: true, payout_ready: payoutReady, priced_items: 0, location_set: locationSet }, error: null };
    }
    if (name === 'submit_partner_payout') { payoutReady = true; return { data: null, error: null }; }
    if (name === 'set_restaurant_location') { locationSet = true; return { data: null, error: null }; }
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});
const view = () => render(<MerchantLanguageProvider><ApplicationStatus staff={staff} phase="submitted" /></MerchantLanguageProvider>);

it('lets the owner add the payout they skipped and shows the menu is still needed', async () => {
  view();
  expect(await screen.findByText('Add your payout details')).toBeVisible();
  expect(screen.getByText('Menu still needed')).toBeVisible();
  fireEvent.change(await screen.findByLabelText('Registered account holder'), { target: { value: 'Fixture Owner' } });
  fireEvent.change(screen.getByLabelText('Egyptian mobile wallet for payouts'), { target: { value: '01000000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit payout details' }));
  expect(await screen.findByText('Payout details received.')).toBeVisible();
  expect(rpc).toHaveBeenCalledWith('submit_partner_payout', {
    p_restaurant_id: 'r1', p_holder: 'Fixture Owner', p_wallet: '01000000000',
  });
});

it('tells a manager that only the owner can add the payout', async () => {
  role.value = 'manager';
  view();
  expect(await screen.findByText(/Only the owner can add these/)).toBeVisible();
  await waitFor(() => expect(screen.queryByLabelText('Registered account holder')).toBeNull());
});

it('lets the owner add the pin they left for later', async () => {
  locationSet = false;
  view();
  expect(await screen.findByText('Put your restaurant on the map')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save the location' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Or search, or paste a Google Maps link'), { target: { value: '27.861, 34.301' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save the location' }));
  expect(await screen.findByText('Location saved.')).toBeVisible();
  expect(rpc).toHaveBeenCalledWith('set_restaurant_location', { p_restaurant_id: 'r1', p_lat: 27.861, p_lng: 34.301 });
});
