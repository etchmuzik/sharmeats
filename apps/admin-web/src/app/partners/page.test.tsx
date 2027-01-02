// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { placeDriver, placeShop, reminder, type Board, type Driver, type Shop } from './board';
import Partners from './page';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn(), level = vi.fn();
  const router = { replace: vi.fn() };
  const client = { rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'boss' } } }, error: null }), mfa: { getAuthenticatorAssuranceLevel: level } },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin', display_name: 'Boss' }, error: null }) }) }) }) };
  return { rpc, level, router, client };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));

const at = '2026-12-31T10:00:00Z';
const shop = (more: Partial<Shop> = {}): Shop => ({ id: 's1', name: 'Coral Grill', service: 'food', area: 'old_market', phone: '+201000000000', visible: false, shown_closed: false, open: false, since: at,
  missing: [], opens_itself: true, held: [], ready_since: null, opened_at: null, stopped_why: null, papers_seen_at: null, papers_checked: false, menu_files: 0, signed_in: true, ...more });
const driver = (more: Partial<Driver> = {}): Driver => ({ id: 'd1', name: 'Test Driver', phone: '+201000000001', vehicle: 'scooter', plate: 'ABC 1', active: true, approved: true, can_work: true, since: at,
  papers_checked: false, papers_seen_at: null, paper_refused: false, papers_waiting: false, rejected_before: false, signed_in: true, ...more });
let board: Omit<Board, 'items' | 'counts' | 'total'> & { shops: Shop[]; drivers: Driver[] };
function boardPage(page = 0) {
  const all = [...board.shops.map(record => ({ record, kind: 'restaurant', turn: placeShop(record).turn })),
    ...board.drivers.map(record => ({ record, kind: 'driver', turn: placeDriver(record, board.switches.driver_papers_first).turn }))];
  const counts: Board['counts'] = {};
  for (const item of all) counts[item.turn] = (counts[item.turn] ?? 0) + 1;
  return { ...board, counts, total: all.length, items: all.slice(25 * page, 25 * page + 25) };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.level.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  board = { switches: { partners_open_themselves: true, driver_papers_first: false, cook_papers_first: true }, shops: [], drivers: [], cooks_waiting: 0, claims_waiting: 0, applications_waiting: 0, calls_waiting: 0, unfinished: [] };
  mocks.rpc.mockImplementation(async (name: string, args) => ({ data: name === 'admin_partner_board_page' ? boardPage(args.p_page) : null, error: null }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/partners/'); vi.restoreAllMocks(); });

it('says whose turn it is for every shop', () => {
  expect(placeShop(shop({ missing: ['terms', 'pin'] }))).toEqual({ turn: 'them', says: 'Still needs: partner terms and map pin.' });
  expect(placeShop(shop({ missing: ['dishes'], menu_files: 2 })).turn).toBe('you');
  expect(placeShop(shop({ missing: ['dishes'], service: 'grocery', opens_itself: false })).says).toContain('products with prices');
  expect(placeShop(shop({ held: ['similar_name'] }))).toEqual({ turn: 'you', says: 'Complete. It waits for you because its name is close to another place.' });
  expect(placeShop(shop()).turn).toBe('ready');
  expect(placeShop(shop({ opens_itself: false })).turn).toBe('you');
  expect(placeShop(shop({ service: 'pharmacy', opens_itself: false })).says).toContain('approve it on Onboarding');
  expect(placeShop(shop({ visible: true, opened_at: at })).says).toBe('Opened by itself on 31 Dec, closed for now.');
  expect(placeShop(shop({ stopped_why: 'hidden' })).turn).toBe('off');
});

it('keeps chasing an owner whose restaurant customers already see as closed', async () => {
  const shown = shop({ visible: true, shown_closed: true, opens_itself: false });
  expect(placeShop({ ...shown, missing: ['terms', 'payout'] })).toEqual({ turn: 'them', says: 'Customers see it as closed. Still needs: partner terms and payout details.' });
  expect(placeShop(shown).turn).toBe('you');
  expect(reminder({ ...shown, missing: ['terms'] })).toContain('before customers can order from Coral Grill');
  board.shops = [{ ...shown, missing: ['terms'] }, { ...shown, id: 's2', name: 'Reef Grill' }];
  render(<Partners />);
  expect(within(await screen.findByRole('article', { name: 'Coral Grill' })).getByRole('link', { name: 'Remind on WhatsApp' })).toBeTruthy();
  const ready = within(screen.getByRole('article', { name: 'Reef Grill' }));
  expect(ready.getByRole('link', { name: 'Open on Onboarding' })).toBeTruthy();
  expect(ready.getByRole('button', { name: 'Hide' })).toBeTruthy();
});

it('never calls a driver ready while nobody has seen their papers', () => {
  expect(placeDriver(driver(), false)).toEqual({ turn: 'unseen', says: 'Can work. Nobody has seen their papers.' });
  expect(placeDriver(driver({ papers_seen_at: at }), false).turn).toBe('ready');
  expect(placeDriver(driver({ papers_checked: true }), true).turn).toBe('ready');
  expect(placeDriver(driver({ can_work: false }), true).turn).toBe('them');
  expect(placeDriver(driver({ approved: false, can_work: false }), false).turn).toBe('you');
  expect(placeDriver(driver({ approved: false, can_work: false, rejected_before: true }), false).says).toContain('said no');
  expect(placeDriver(driver({ papers_waiting: true }), false).says).toContain('They can work meanwhile');
  expect(placeDriver(driver({ paper_refused: true, can_work: false }), false).turn).toBe('them');
  expect(placeDriver(driver({ active: false, can_work: false }), false).turn).toBe('off');
});

it('writes the missing steps in both languages', () => {
  const text = reminder(shop({ missing: ['terms', 'payout'] }));
  expect(text).toContain('وافق على شروط الشركاء'); expect(text).toContain('accept the partner terms'); expect(text).toContain('add where we pay you');
  expect(text).not.toContain('map');
});

it('pauses a driver, records papers seen by hand and hides a restaurant', async () => {
  board.drivers = [driver()]; board.shops = [shop({ visible: true, opened_at: at })];
  render(<Partners />);
  const unseen = await screen.findByRole('region', { name: 'Working, papers not seen' });
  fireEvent.click(within(unseen).getByRole('button', { name: 'I saw their papers' }));
  const save = within(unseen).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(within(unseen).getByLabelText(/What you saw/), { target: { value: 'All three in person' } });
  fireEvent.click(save);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_record_papers_seen', { p_kind: 'driver', p_id: 'd1', p_note: 'All three in person' }));
  await screen.findByText('Papers seen for Test Driver.');
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_set_driver_state', { p_driver_id: 'd1', p_verified: null, p_active: false }));
  await screen.findByText('Test Driver is paused.');
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_hide_partner', { p_restaurant_id: 's1' }));
});

it('asks before the easy side of a switch, and not before the careful one', async () => {
  render(<Partners />);
  const drivers = await screen.findByRole('switch', { name: 'New drivers start before you see their papers' });
  expect(drivers.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(drivers);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_set_partner_switch', { p_key: 'driver_papers_first', p_on: true }));
  expect(window.confirm).not.toHaveBeenCalled();
  await screen.findByText(/start before you see their papers: off/);
  vi.mocked(window.confirm).mockReturnValue(false);
  fireEvent.click(screen.getByRole('switch', { name: /^Cooks and chefs/ }));
  expect(window.confirm).toHaveBeenCalledOnce();
  expect(mocks.rpc).not.toHaveBeenCalledWith('admin_set_partner_switch', expect.objectContaining({ p_key: 'cook_papers_first' }));
});

it('shows people waiting elsewhere, says why a change was refused, and never calls a failure an empty list', async () => {
  board.claims_waiting = 1; board.drivers = [driver({ approved: false, can_work: false })];
  render(<Partners />);
  expect((await screen.findByRole('link', { name: /^1 person asked to manage/ })).getAttribute('href')).toMatch(/^\/claims/);
  mocks.rpc.mockImplementation(async (name: string) => name === 'admin_partner_board_page' ? { data: boardPage(), error: null } : { data: null, error: { message: 'KYC_INCOMPLETE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Let them start' }));
  await screen.findByText('Their papers have to be seen first.');
  cleanup();
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
  render(<Partners />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('Nobody waits for you here.')).toBeNull();
});

it('reads nothing without the authenticator code', async () => {
  mocks.level.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
  render(<Partners />);
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalled());
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('opens the selected menu or review by ID and keeps the originating page', async () => {
  board.shops = Array.from({ length: 26 }, (_, i) => shop({ id: 'grill-' + i, missing: ['dishes'], menu_files: 1 }));
  render(<Partners />);
  expect(await screen.findByText('Waiting for you (26)')).toBeTruthy();
  expect(screen.getAllByRole('link', { name: 'Open menu files' })[1].getAttribute('href')).toBe('/menu-files?restaurant=grill-1');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect((await screen.findByRole('link', { name: 'Open menu files' })).getAttribute('href')).toBe('/menu-files?restaurant=grill-25');
  expect(window.location.search).toBe('?page=2');
  expect(screen.queryByText('Nobody waits for you here.')).toBeNull();
  cleanup();
  render(<Partners />);
  expect((await screen.findByRole('link', { name: 'Review documents' })).getAttribute('href')).toBe('/kyc?restaurant=grill-25');
});

it('targets the rider who sent papers', async () => {
  board.drivers = [driver({ papers_waiting: true })];
  render(<Partners />);
  expect((await screen.findByRole('link', { name: 'Check their papers' })).getAttribute('href')).toBe('/kyc?driver=d1');
});
