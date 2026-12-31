// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import KitchenProviders from './page';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn();
  const router = { replace: vi.fn() };
  const client = { rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'boss' } } }, error: null }),
    mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null }) } },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin', display_name: 'Boss' }, error: null }) }) }) }) };
  return { rpc, router, client };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));

const service = (name: 'meals' | 'chef', state: string, extra = {}) => ({ service: name, state, health_valid_until: null, pause_reason: null, upcoming: 0, ...extra });
const cook = { id: 'c1', name: 'Test Cook', area: 'Hadaba', bio: 'Koshary', status: 'pending', phone: '01000000000', blocked: false,
  services: [service('meals', 'waiting'), service('chef', 'waiting')] };
let rows: unknown[];
let refusal: string | null;
beforeEach(() => {
  rows = [cook]; refusal = null;
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (name: string) => name === 'kitchen_admin_applications'
    ? { data: rows, error: null } : { data: 'c1', error: refusal ? { message: refusal } : null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function tickAll(section: HTMLElement) {
  for (const box of within(section).getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.change(within(section).getByLabelText('Certificate valid until'), { target: { value: '2099-01-01' } });
}

it('approves one service only, once every check is ticked', async () => {
  render(<KitchenProviders />);
  const chef = await screen.findByRole('region', { name: 'Private chef for Test Cook' });
  const approve = within(chef).getByRole('button', { name: 'Approve private chef' }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  expect(within(chef).getByText(/^Still needed: Saw their ID/)).toBeTruthy();
  await tickAll(chef);
  expect(approve.disabled).toBe(false);
  fireEvent.click(within(chef).getAllByRole('checkbox')[1]);
  expect(approve.disabled).toBe(true);
  expect(within(chef).getByText('Still needed: Saw a valid health certificate in their name')).toBeTruthy();
  fireEvent.click(within(chef).getAllByRole('checkbox')[1]);
  fireEvent.change(within(chef).getByLabelText('Certificate valid until'), { target: { value: '2020-01-01' } });
  expect(approve.disabled).toBe(true);
  fireEvent.change(within(chef).getByLabelText('Certificate valid until'), { target: { value: '2099-01-01' } });
  const meals = screen.getByRole('region', { name: 'Homemade meals for Test Cook' });
  expect((within(meals).getByRole('button', { name: 'Approve homemade meals' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(approve);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('kitchen_admin_approve_service', { p_id: 'c1', p_service: 'chef',
    p_checks: { identity: true, health_certificate: true, payment: true, terms: true, health_valid_until: '2099-01-01' } }));
  expect(await screen.findByText('Test Cook: private chef approved.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'English message' }).getAttribute('href')).toContain('wa.me/201000000000');
});

it('pauses one service with a reason and says what stays booked', async () => {
  rows = [{ ...cook, status: 'approved', services: [service('meals', 'live', { health_valid_until: '2020-01-01', upcoming: 2 }),
    service('chef', 'paused', { health_valid_until: '2099-01-01', pause_reason: 'Customer complaint' })] }];
  render(<KitchenProviders />);
  const meals = await screen.findByRole('region', { name: 'Homemade meals for Test Cook' });
  expect(within(meals).getByText(/The health certificate ended on 2020-01-01/)).toBeTruthy();
  expect(within(meals).getByText('Stopped, certificate ended')).toBeTruthy();
  expect(screen.getByText('Paused because: Customer complaint')).toBeTruthy();
  const pause = within(meals).getByRole('button', { name: 'Pause homemade meals' }) as HTMLButtonElement;
  expect(pause.disabled).toBe(true);
  fireEvent.change(within(meals).getByLabelText('Reason to pause homemade meals'), { target: { value: 'Certificate ended' } });
  fireEvent.click(pause);
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('2 agreed bookings stay as they are.'));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('kitchen_admin_pause_service', { p_id: 'c1', p_service: 'meals', p_reason: 'Certificate ended' }));
});

it('sends an application back with a reason, and explains a refusal', async () => {
  render(<KitchenProviders />);
  const back = await screen.findByRole('button', { name: 'Send back' }) as HTMLButtonElement;
  expect(back.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('What should they correct?'), { target: { value: 'Remove the street address' } });
  fireEvent.click(back);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('kitchen_admin_review', { p_id: 'c1', p_approve: false }));
  expect(decodeURIComponent((await screen.findByRole('link', { name: 'English message' })).getAttribute('href')!)).toContain('Remove the street address');
  refusal = 'NO_OPEN_APPLICATION';
  const meals = screen.getByRole('region', { name: 'Homemade meals for Test Cook' });
  await tickAll(meals);
  fireEvent.click(within(meals).getByRole('button', { name: 'Approve homemade meals' }));
  expect(await screen.findByText(/was sent back or the account is blocked/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'English message' })).toBeNull();
});

it('lets the papers follow later only while the switch says so', async () => {
  const read = mocks.rpc.getMockImplementation()!;
  mocks.rpc.mockImplementation(async (name: string) => name === 'partner_rules' ? { data: { cook_papers_first: false }, error: null } : read(name));
  render(<KitchenProviders />);
  const chef = await screen.findByRole('region', { name: 'Private chef for Test Cook' });
  await within(chef).findByText(/can follow later/);
  const approve = within(chef).getByRole('button', { name: 'Approve private chef' }) as HTMLButtonElement;
  const boxes = within(chef).getAllByRole('checkbox');
  fireEvent.click(boxes[2]); fireEvent.click(boxes[3]);
  expect(approve.disabled).toBe(false);
  // Half the papers is not an answer.
  fireEvent.click(boxes[0]); expect(approve.disabled).toBe(true); fireEvent.click(boxes[0]);
  fireEvent.click(approve);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('kitchen_admin_approve_service', { p_id: 'c1', p_service: 'chef', p_checks: { payment: true, terms: true } }));
});
