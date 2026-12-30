// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Restaurant } from '@/lib/types';
import { RestaurantAccess } from './RestaurantAccess';
import { RestaurantEditor } from './RestaurantEditor';

const { rpc, toast, newLogin, onboardRestaurant } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn(), newLogin: vi.fn(), onboardRestaurant: vi.fn() }));
vi.mock('@/lib/adminAccounts', async load => ({ ...await load<object>(), newLogin, onboardRestaurant }));
const notify = vi.hoisted(() => ({ toast: null as unknown }));
notify.toast = toast;
vi.mock('../Toast', () => ({ useToast: () => notify }));
vi.mock('./MenuManager', () => ({ MenuManager: () => null }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc, from: () => { const query = { select: () => query, eq: () => query, single: async () => ({ data: { phone: '01000000000', address: 'Old Street' }, error: null }) }; return query; },
}) }));
afterEach(() => { people.logins = logins; people.status = []; newLogin.mockReset(); onboardRestaurant.mockReset(); cleanup(); vi.restoreAllMocks(); rpc.mockReset(); toast.mockReset(); });

const people = { logins: [] as object[], status: [] as object[] };
const logins = [{ profile_id: 'p1', email: 'owner@example.invalid', staff_role: 'owner', added_at: '2026-01-01T00:00:00Z' }];
people.logins = logins;
const answer = (calls: Record<string, unknown>) => rpc.mockImplementation(async (name: string) => {
  if (name === 'admin_restaurant_logins') return { data: people.logins, error: null };
  if (name === 'admin_login_status') return { data: people.status, error: null };
  const reply = calls[name];
  return reply instanceof Error ? { data: null, error: { message: reply.message } } : { data: reply ?? null, error: null };
});

it('saves the phone and address', async () => {
  answer({});
  render(<RestaurantAccess restaurantId="r1" name="Fixture Grill" />);
  fireEvent.change(await screen.findByLabelText('Phone'), { target: { value: '01099999999' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save contact details' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_edit_restaurant_contact', { p_id: 'r1', p_phone: '01099999999', p_address: 'Old Street' }));
});

it('changes and removes a login, and explains when it is the last one', async () => {
  answer({ admin_change_restaurant_login: new Error('LAST_MANAGER') });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<RestaurantAccess restaurantId="r1" name="Fixture Grill" />);
  const remove = await screen.findByRole('button', { name: 'Remove owner@example.invalid' });
  fireEvent.click(remove);
  expect(rpc).not.toHaveBeenCalledWith('admin_change_restaurant_login', expect.anything());
  confirm.mockReturnValue(true);
  fireEvent.click(remove);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_change_restaurant_login', { p_restaurant_id: 'r1', p_profile_id: 'p1', p_role: null }));
  await waitFor(() => expect(toast).toHaveBeenCalledWith('This is the only owner or manager. Hide the restaurant first, or add another owner or manager.', 'error'));
  answer({});
  await waitFor(() => expect((screen.getByLabelText('Role of owner@example.invalid') as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Role of owner@example.invalid'), { target: { value: 'manager' } });
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_change_restaurant_login', { p_restaurant_id: 'r1', p_profile_id: 'p1', p_role: 'manager' }));
});

const place = { id: 'r1', slug: 'fixture', name: 'Fixture Grill', description: '', cuisines: [], cuisine_label: '', cover_image: '', logo: null, zone: 'naama', rating: 0, rating_count: 0, prep_time_low: 1, prep_time_high: 2, delivery_fee_egp: 0, min_order_egp: 0, tourist_safe: false, is_open: false, is_open_24h: false, featured: false, featured_manual: false, promo: null, is_active: false } as Restaurant;

it('hides a restaurant with records, after saying so', async () => {
  answer({ admin_restaurant_delete_preview: { live_orders: 0, claim_waiting: false, keeps_records: true }, admin_remove_restaurant: 'hidden' });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const deleted = vi.fn();
  render(<RestaurantEditor restaurant={place} onSaved={vi.fn()} onDeleted={deleted} />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('closed and hidden instead of erased')));
  await waitFor(() => expect(deleted).toHaveBeenCalledTimes(1));
  expect(rpc).toHaveBeenCalledWith('admin_remove_restaurant', { p_id: 'r1' });
});

it.each([
  [{ live_orders: 1, claim_waiting: false, keeps_records: true }, /order in progress/],
  [{ live_orders: 0, claim_waiting: true, keeps_records: true }, /claim is waiting/],
])('refuses to delete a restaurant that is in use', async (facts, words) => {
  answer({ admin_restaurant_delete_preview: facts });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<RestaurantEditor restaurant={place} onSaved={vi.fn()} onDeleted={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(words), 'error'));
  expect(confirm).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalledWith('admin_remove_restaurant', expect.anything());
});

it('makes the first login for a restaurant and a message to its owner', async () => {
  people.logins = [];
  answer({});
  onboardRestaurant.mockImplementation(async () => { people.logins = logins; return { ok: true, email: 'owner-201000000000@owners.sharmeats.online', linkToken: 'a1b2'.repeat(10), restaurantId: 'r1', profileId: 'p1' }; });
  render(<RestaurantAccess restaurantId="r1" name="Fixture Grill" />);
  const make = await screen.findByRole('button', { name: 'Generate login' });
  expect((make as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Owner’s name'), { target: { value: 'Fixture Owner' } });
  fireEvent.change(screen.getByLabelText('Owner’s mobile'), { target: { value: '01000000000' } });
  fireEvent.change(screen.getByLabelText('How you checked them (no ID numbers)'), { target: { value: 'Met at the counter' } });
  fireEvent.click(make);
  const send = await screen.findByRole('link', { name: 'Send in Arabic' });
  expect(onboardRestaurant).toHaveBeenCalledWith(expect.anything(), { owner_name: 'Fixture Owner', owner_phone: '01000000000', owner_role: 'owner', proof: 'Met at the counter', restaurant_id: 'r1' });
  expect(send.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/201000000000\?text=/);
  expect(decodeURIComponent(send.getAttribute('href')!)).toContain('#restaurant=');
});

it('makes a new link for an owner, and leaves the chat to the admin when the number is unknown', async () => {
  answer({});
  people.status = [{ record_id: 'r1', profile_id: 'p1', signed_in_at: '2026-01-01T00:00:00Z', link_state: 'used', link_expires_at: null }, { record_id: 'r2', profile_id: 'p1', signed_in_at: null, link_state: 'sent', link_expires_at: null }];
  newLogin.mockResolvedValue({ ok: true, email: 'owner@example.invalid', linkToken: 'a1b2'.repeat(10) });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<RestaurantAccess restaurantId="r1" name="Fixture Grill" />);
  expect(await screen.findByText('Has signed in.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New login link for owner@example.invalid' }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('old password stops working'));
  expect(newLogin).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'New login link for owner@example.invalid' }));
  expect((await screen.findByRole('link', { name: 'Send in Arabic' })).getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/);
  expect(newLogin).toHaveBeenCalledWith(expect.anything(), { kind: 'restaurant', recordId: 'r1', profileId: 'p1' }, 'link');
});
