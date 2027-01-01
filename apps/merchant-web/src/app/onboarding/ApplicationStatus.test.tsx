import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { ApplicationStatus } from './ApplicationStatus';

const upload = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ value: 'owner' }));
const papers = vi.hoisted(() => ({ list: [] as unknown[] }));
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
  papersFor: (own: { service?: string; required_docs?: string[] } | null) => [{ key: 'tax_card', label: 'Tax card', hint: 'البطاقة الضريبية' }]
    .filter((type) => !own?.service || own.required_docs?.includes(type.key)),
  listMyKycDocuments: async () => papers.list, uploadKycDocument: upload,
  UnusablePhotoError: class extends Error {},
  refusalReason: (note: string | null, ar: boolean) => note?.split('\n')[ar ? 0 : 1] ?? null,
}));
const menu = vi.hoisted(() => ({ received: 0 }));
vi.mock('./MenuFiles', async () => {
  const { useEffect } = await import('react');
  return { MenuFiles: ({ onWaiting }: { onWaiting: (received: number, onTheWay: number) => void }) => {
    useEffect(() => { onWaiting(menu.received, 0); }, [onWaiting]);
    return <p>Menu files box</p>;
  } };
});
const reading = vi.hoisted(() => ({ toConfirm: 0 }));
vi.mock('./MenuReading', async () => {
  const { useEffect } = await import('react');
  return { MenuReading: ({ onToConfirm }: { onToConfirm: (dishes: number) => void }) => {
    useEffect(() => { onToConfirm(reading.toConfirm); }, [onToConfirm]);
    return null;
  } };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const staff = {
  restaurant_id: 'r1',
  restaurants: { onboarding_status: 'submitted', onboarding_rejection_reason: null, name: 'Fixture' },
};
let payoutReady = false;
let pricedItems = 0;
let locationSet: boolean | undefined;
let docsRequired: boolean | undefined;
let opening: { opens_itself?: boolean; dishes_needed?: number } = {};
beforeEach(() => {
  localStorage.clear();
  payoutReady = false;
  pricedItems = 0;
  papers.list = [];
  menu.received = 0;
  reading.toConfirm = 0;
  locationSet = undefined;
  docsRequired = undefined;
  opening = {};
  role.value = 'owner';
  upload.mockReset();
  rpc.mockReset();
  rpc.mockImplementation(async (name: string) => {
    if (name === 'partner_onboarding_checklist') {
      return { data: { terms_accepted: true, payout_ready: payoutReady, priced_items: pricedItems, location_set: locationSet, docs_required: docsRequired, ...opening }, error: null };
    }
    if (name === 'submit_partner_payout') { payoutReady = true; return { data: null, error: null }; }
    if (name === 'set_restaurant_location') { locationSet = true; return { data: null, error: null }; }
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});
const view = () => render(<MerchantLanguageProvider><ApplicationStatus staff={{ ...staff, staff_role: role.value }} phase="submitted" /></MerchantLanguageProvider>);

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
  fireEvent.change(screen.getByLabelText('Or paste a Google Maps link'), { target: { value: '27.861, 34.301' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save the location' }));
  expect(await screen.findByText('Location saved.')).toBeVisible();
  expect(rpc).toHaveBeenCalledWith('set_restaurant_location', { p_restaurant_id: 'r1', p_lat: 27.861, p_lng: 34.301 });
});

it('lists what the owner still has to do, and links to the menu before approval', async () => {
  view();
  expect(await screen.findByText('Your next steps')).toBeVisible();
  expect(screen.getByText('add your payout details, send 1 document photo, send your menu.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Add dishes yourself' })).toHaveAttribute('href', '/menu?brand=r1');
});

it('says it is our turn once the owner has sent everything', async () => {
  payoutReady = true;
  pricedItems = 12;
  papers.list = [{ id: 'd1', doc_type: 'tax_card', status: 'pending', review_note: null, created_at: '2026-12-30T10:00:00Z' }];
  view();
  expect(await screen.findByText('Everything is in. It is our turn now.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Edit the menu' })).toBeVisible();
});

it('gives the reason for a refused document in the reader’s language', async () => {
  papers.list = [{ id: 'd1', doc_type: 'tax_card', status: 'rejected', review_note: 'الصورة مش واضحة\nThe photo is not clear', created_at: '2026-12-30T10:00:00Z' }];
  view();
  expect(await screen.findByText(/The photo is not clear/)).toBeVisible();
  expect(screen.queryByText(/الصورة مش واضحة/)).toBeNull();
});

it('leaves the dishes to the team once the menu file is here', async () => {
  payoutReady = true;
  menu.received = 2;
  papers.list = [{ id: 'd1', doc_type: 'tax_card', status: 'pending', review_note: null, created_at: '2026-12-30T10:00:00Z' }];
  view();
  expect(await screen.findByText('Everything is in. It is our turn now.')).toBeVisible();
  expect(screen.getByText('We have your menu')).toBeVisible();
});

it('lets the owner select the same photo again after an upload fails', async () => {
  upload.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(async () => {
    papers.list = [{ id: 'd1', doc_type: 'tax_card', status: 'pending', review_note: null, created_at: '2026-12-30T10:00:00Z' }];
  });
  view();
  const input = await screen.findByLabelText('Upload') as HTMLInputElement;
  const photo = new File(['fixture'], 'tax-card.png', { type: 'image/png' });
  // jsdom does not populate the file input value when fireEvent supplies files.
  Object.defineProperty(input, 'value', { configurable: true, writable: true, value: photo.name });
  fireEvent.change(input, { target: { files: [photo] } });
  expect(await screen.findByText(/The photo did not upload/)).toBeVisible();
  expect(input).toBeEnabled();
  expect(input.value).toBe('');

  fireEvent.change(input, { target: { files: [photo] } });
  expect(await screen.findByText(/Tax card · under review/)).toBeVisible();
  expect(screen.queryByText(/The photo did not upload/)).toBeNull();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload).toHaveBeenNthCalledWith(2, expect.anything(), 'r1', 'tax_card', photo);
});

it('asks for no papers once the database says so, and still takes one', async () => {
  docsRequired = false;
  payoutReady = true;
  pricedItems = 12;
  view();
  expect(await screen.findByText('Everything is in. It is our turn now.')).toBeVisible();
  expect(screen.getByText('Business papers can come later')).toBeVisible();
  expect(screen.queryByText(/Business documents \(/)).toBeNull();
  expect(screen.queryByText(/document photo/)).toBeNull();
  upload.mockResolvedValueOnce(undefined);
  fireEvent.change(screen.getByLabelText('Upload'), { target: { files: [new File(['x'], 'tax.png', { type: 'image/png' })] } });
  await waitFor(() => expect(upload).toHaveBeenCalledWith(expect.anything(), 'r1', 'tax_card', expect.any(File)));
});

it('tells the owner when the restaurant opens by itself, and what it still needs', async () => {
  payoutReady = true; pricedItems = 3; locationSet = true; docsRequired = false; opening = { opens_itself: true, dishes_needed: 5 };
  const { unmount } = view();
  expect(await screen.findByText(/add 2 more dishes with a price\.$/i)).toBeVisible();
  unmount();
  pricedItems = 5;
  view();
  expect(await screen.findByText('Everything is in. Your restaurant opens by itself.')).toBeVisible();
  expect(screen.getByText(/about half an hour after your last menu change/)).toBeVisible();
});

it('says it is our turn when a person looks first', async () => {
  payoutReady = true; pricedItems = 5; locationSet = true; docsRequired = false; opening = { opens_itself: false, dishes_needed: 5 };
  view();
  expect(await screen.findByText('Everything is in. It is our turn now.')).toBeVisible();
});

it('asks the owner to check dishes that were read from their menu, and does not call them a menu yet', async () => {
  payoutReady = true;
  menu.received = 2;
  reading.toConfirm = 26;
  view();
  expect(await screen.findByText('Check your dishes')).toBeVisible();
  expect(screen.getByText(/They count once you confirm the prices/)).toBeVisible();
  expect(screen.getAllByText(/check the prices of your dishes and confirm them/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Menu ready/)).toBeNull();
});

it('keeps unconfirmed prices separate from the automatic listing threshold', async () => {
  payoutReady = true; pricedItems = 3; locationSet = true; docsRequired = false;
  opening = { opens_itself: true, dishes_needed: 5 };
  menu.received = 1; reading.toConfirm = 2;
  view();
  expect(await screen.findByText('Check your dishes')).toBeVisible();
  expect(screen.getByText('check the prices of your dishes and confirm them.')).toBeVisible();
  expect(screen.queryByText(/Menu ready|Your restaurant opens by itself/)).toBeNull();
});

it('lets the company pickup manager sign for this branch and check stock, leaving payout with operations', async () => {
  const pickup = {
    restaurant_id: 'pickup', staff_role: 'manager',
    restaurants: { ...staff.restaurants, merchant_type: 'own_brand', vertical_id: 'grocery', zone: 'hadaba' },
  };
  rpc.mockImplementation(async (name: string) => name === 'partner_onboarding_checklist'
    ? { data: { terms_accepted: false, payout_ready: false, service: 'grocery', docs_required: false, reviewed_off_sale: 2 }, error: null }
    : { data: null, error: null });
  render(<MerchantLanguageProvider><ApplicationStatus staff={pickup} phase="submitted" /></MerchantLanguageProvider>);
  expect(await screen.findByText(/Sharm Eats must complete the company payout/)).toBeVisible();
  expect(screen.getByText(/check stock for 2 reviewed products/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Check branch stock' })).toHaveAttribute('href', '/menu?brand=pickup');
  expect(screen.queryByLabelText('Registered account holder')).toBeNull();
  expect(screen.queryByText('Menu files box')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /Accept/i }));
  await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  expect(rpc).toHaveBeenCalledWith('accept_partner_terms', { p_restaurant_id: 'pickup', p_terms_version: '2026-12-31-merchant-v3' });
  expect(rpc).not.toHaveBeenCalledWith('submit_partner_payout', expect.anything());
});

it('does not let a staff-only membership sign terms or submit a payout', async () => {
  role.value = 'staff';
  rpc.mockResolvedValue({ data: { terms_accepted: false, payout_ready: false }, error: null });
  view();
  expect(await screen.findByText(/An owner or manager must accept/)).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByLabelText('Registered account holder')).toBeNull();
});

it('keeps company payout details with operations even for a branch owner', async () => {
  const pickup = {
    restaurant_id: 'pickup', staff_role: 'owner',
    restaurants: { ...staff.restaurants, merchant_type: 'own_brand', vertical_id: 'pharmacy', zone: 'hadaba' },
  };
  render(<MerchantLanguageProvider><ApplicationStatus staff={pickup} phase="submitted" /></MerchantLanguageProvider>);
  expect(await screen.findByText(/Sharm Eats must complete the company payout/)).toBeVisible();
  expect(screen.queryByLabelText('Registered account holder')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Submit payout details' })).toBeNull();
});
