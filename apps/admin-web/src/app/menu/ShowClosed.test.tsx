// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ShowClosed } from './ShowClosed';

const { rpc, toast } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
const notify = vi.hoisted(() => ({ toast: null as unknown }));
notify.toast = toast;
vi.mock('../Toast', () => ({ useToast: () => notify }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));

const ready = { shown: false, note: null, blockers: [] as string[], missing: ['login', 'terms', 'payout'], dishes: 69, without_photo: 12, examples: [{ name: 'Beef Taco', price_egp: 190 }] };
let state: object | null = ready, refused: string | null = null;
beforeEach(() => {
  state = ready; refused = null;
  rpc.mockImplementation(async (name: string) => name === 'admin_shown_closed_state'
    ? { data: state, error: state ? null : { message: 'down' } } : { data: null, error: refused ? { message: refused } : null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockReset(); toast.mockReset(); });
const open = (more = {}) => {
  const onChanged = vi.fn();
  render(<ShowClosed restaurantId="r1" name="Fixture Grill" visible={false} unsaved={false} onChanged={onChanged} {...more} />);
  return onChanged;
};
const write = (value: string) => fireEvent.change(screen.getByLabelText(/Who agreed/), { target: { value } });
const press = () => screen.getByRole('button', { name: 'Show as closed' }) as HTMLButtonElement;

it('shows one restaurant as closed, with the menu the admin saw and who agreed', async () => {
  const onChanged = open();
  await screen.findByText(/69 dishes, 12 without a photo/);
  expect(screen.getByText('Beef Taco')).toBeTruthy();
  expect(press().disabled).toBe(true);
  write(' Agreed with the owner ');
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(press());
  expect(rpc).not.toHaveBeenCalledWith('admin_show_restaurant_closed', expect.anything());
  fireEvent.click(press());
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_show_restaurant_closed', { p_restaurant_id: 'r1', p_dishes: 69, p_note: 'Agreed with the owner' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('as closed, with 69 dishes'));
});

it('says why a made-up menu can’t be shown, and offers no button', async () => {
  state = { ...ready, blockers: ['MENU_GENERATED'] };
  open();
  await screen.findByText(/came with the June import and are made up/);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([['ALREADY_APPROVED'], ['ALREADY_VISIBLE'], ['NOT_A_PARTNER_RESTAURANT']])('stays away for %s', async (code) => {
  state = { ...ready, blockers: [code, 'MENU_GENERATED'] };
  open();
  await waitFor(() => expect(rpc).toHaveBeenCalled());
  await Promise.resolve();
  expect(screen.queryByRole('region')).toBeNull();
});

it('waits for unsaved edits, and explains a menu that changed meanwhile', async () => {
  open({ unsaved: true });
  await screen.findByText('Save your changes below first.');
  write('Agreed with the owner');
  expect(press().disabled).toBe(true);
  cleanup();
  refused = 'MENU_CHANGED';
  const onChanged = open();
  await screen.findByText(/69 dishes/);
  write('Agreed with the owner');
  fireEvent.click(press());
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('The menu changed'), 'error'));
  expect(onChanged).not.toHaveBeenCalled();
});

it('says what the owner still owes, and hides it again', async () => {
  state = { ...ready, shown: true, note: 'Agreed by phone', blockers: [] };
  open({ visible: true });
  await screen.findByText('The owner still has to give: a login, the partner terms, payout details.');
  fireEvent.click(screen.getByRole('button', { name: 'Hide from customers' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin_hide_partner', { p_restaurant_id: 'r1' }));
});
