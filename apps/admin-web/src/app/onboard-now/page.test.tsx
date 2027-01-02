// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OnboardNowPage from './page';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn(), onboardRestaurant = vi.fn(), toast = vi.fn(), router = { replace: vi.fn() };
  const db = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'admin-id' } } } }) },
    from: () => ({ select: () => ({ eq: () => ({
      single: async () => ({ data: { role: 'admin' } }), order: async () => ({ data: [{ id: 'zone', name_en: 'Bay' }] }),
    }) }) }), rpc,
  };
  return { db, rpc, onboardRestaurant, toast, router };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.db }));
vi.mock('@/lib/adminAccounts', () => ({ onboardRestaurant: mocks.onboardRestaurant }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/components/InviteLinks', () => ({ InviteLinks: () => null }));
vi.mock('@/components/LoginCard', () => ({ LoginCard: () => null }));
vi.mock('@/components/MenuUploadBox', () => ({
  MenuUploadBox: ({ onBusy }: { onBusy: (busy: boolean) => void }) =>
    <button onClick={() => onBusy(true)}>Begin upload</button>,
}));

beforeEach(() => {
  mocks.onboardRestaurant.mockImplementation(async (_, { name }: { name: string }) => ({
    ok: true, restaurantId: name + '-id', profileId: 'profile', linkToken: 'secret',
  }));
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'import_merchant_menu' ? { items_created: 2 } : [] }));
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.resetAllMocks(); vi.restoreAllMocks(); });

function fill(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
async function signup(name: string, role: string) {
  await screen.findByText('Not listed: add a new restaurant');
  expect(button('Restaurant').getAttribute('aria-pressed')).toBe('true');
  expect(button('Manager').getAttribute('aria-pressed')).toBe('false');
  expect(button('Owner').getAttribute('aria-pressed')).toBe('false');
  expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('');
  fireEvent.click(button(name === 'Store' ? 'Grocery' : /Not listed/));
  fill(/^(Shop|Restaurant) name/, name);
  fill('Area', 'zone');
  fill(/Street or landmark/, 'Main Street');
  fill('Full name', 'Test Applicant');
  fill(/Mobile/, '01055555555');
  fill('How you checked them', 'Checked at shop');
  expect(button('Generate login').disabled).toBe(true);
  fireEvent.click(button(role));
  fireEvent.click(button('Generate login'));
  const input = await screen.findByLabelText('Quick menu') as HTMLTextAreaElement;
  expect(input.value).toBe('');
  expect(screen.getByText(/0 dishes in 0 sections ready/)).toBeTruthy();
}

const draft = 'Mains:\nSoup 45\nDrinks:\nTea 15';
it.each(['unsaved', 'unconfirmed'])('starts a clean signup and resumes the original %s menu only by its own restaurant ID', async scenario => {
  render(<OnboardNowPage />);
  await signup('Store', 'Manager');
  fill('Quick menu', draft);
  if (scenario === 'unconfirmed') {
    let finish!: (result: unknown) => void;
    mocks.rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(button('Add 2 dishes'));
    expect(button('Sign up another restaurant').disabled).toBe(true);
    expect((screen.getByLabelText('Quick menu') as HTMLTextAreaElement).disabled).toBe(true);
    await act(async () => { finish({ data: { items_created: 1 } }); });
    expect(screen.getByRole('alert').textContent).toContain('Store');
  }
  fireEvent.click(button('Sign up another restaurant'));
  expect(button(/Resume menu for Store/)).toBeTruthy();
  await signup('Cafe', 'Owner');
  expect(mocks.onboardRestaurant.mock.calls[1][1]).toMatchObject({ name: 'Cafe', owner_role: 'owner', service: undefined });
  expect(sessionStorage.getItem('sharmeats.signup-menus.admin-id')).not.toContain('secret');
  fireEvent.click(button('Sign up another restaurant'));
  fireEvent.click(button(/Resume menu for Store/));
  expect((screen.getByLabelText('Quick menu') as HTMLTextAreaElement).value).toBe(draft);
  expect(screen.getByText('Open full menu editor').getAttribute('href')).toBe('/menu?restaurant=Store-id');
  fireEvent.click(button('Add 2 dishes'));
  await screen.findByText(/2 saved so far/);
  expect(sessionStorage.getItem('sharmeats.signup-menus.admin-id')).toBeNull();
  const writes = mocks.rpc.mock.calls.filter(([name]) => name === 'import_merchant_menu');
  expect(writes.length).toBe(scenario === 'unsaved' ? 1 : 2);
  for (const [, payload] of writes) expect(payload).toMatchObject({
    p_restaurant_id: 'Store-id',
    p_rows: [{ section_name: 'Mains', item_name: 'Soup', price_egp: 45 },
      { section_name: 'Drinks', item_name: 'Tea', price_egp: 15 }],
  });
});

it('recovers in memory if session storage is blocked and prevents switching during a file upload', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  render(<OnboardNowPage />);
  await signup('Cafe', 'Owner');
  fill('Quick menu', draft);
  fireEvent.click(button('Sign up another restaurant'));
  fireEvent.click(button(/Resume menu for Cafe/));
  expect((screen.getByLabelText('Quick menu') as HTMLTextAreaElement).value).toBe(draft);
  fireEvent.click(button('Begin upload'));
  expect(button('Sign up another restaurant').disabled).toBe(true);
});
