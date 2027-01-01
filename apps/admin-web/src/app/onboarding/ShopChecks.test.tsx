// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LaunchChecklist, ShopProduct } from '@/lib/onboardingQueue';
import { ShopChecks } from './ShopChecks';

const api = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn(), answers: {} as Record<string, { data?: unknown; error: unknown }> }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc: api.rpc }) }));

const checks: LaunchChecklist = {
  shop_alerts: { logins: 1, with_alerts: 0 }, accepts_cash: true, licence_document_id: 'document-1',
  riders: { approved: 0, with_alerts: 0, near_and_free: 0, near_with_alerts: 0, near_with_cash_room: 0 },
  pickup: { pin: true, inside: true }, radius_m: 8000,
  areas: [{ area: 'naama', in_reach: true, fee: true, dispatch: 'manual' }], dispatch: { automatic_areas: 0, staffed_areas: 1, staff: 2, automatic_running: true },
  todo: ['SHOP_ALERTS', 'RIDER_APPROVED', 'RIDER_NEAR'],
};
const product = (over: Partial<ShopProduct>): ShopProduct => ({
  id: 'p1', name: 'Sun cream', description: 'Factor 50', image: '', unit: 'each', barcode: '622', price_egp: 60, on_sale: false, prescription: false, options: [], category: null, version: 'v1', ...over,
});
const shop = { id: 's1', name: 'Made-up shop', status: 'submitted', visible: false, signed_off: false };
beforeEach(() => {
  api.answers = { admin_launch_checklist: { data: checks, error: null }, admin_shop_products: { data: [product({})], error: null } };
  api.rpc.mockReset().mockImplementation(async (name: string) => api.answers[name] ?? { error: null });
  api.toast.mockReset();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const open = async (service: 'grocery' | 'pharmacy', over = {}, onSaved = async () => {}) => {
  const { container } = render(<ShopChecks shop={{ ...shop, ...over }} service={service} onSaved={onSaved} />);
  expect(api.rpc).not.toHaveBeenCalled();
  const details = container.querySelector('details') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  await screen.findByText(/^To do: shop alerts/);
};

it('reads a grocery’s launch checklist and products only when it is opened, and offers no sign-off', async () => {
  await open('grocery');
  expect(screen.getByText('Ready: delivery fees, the same as Food’s in every area')).toBeTruthy();
  expect(api.rpc.mock.calls).toEqual([['admin_launch_checklist', { p_restaurant_id: 's1' }], ['admin_shop_products', { p_restaurant_id: 's1' }]]);
  expect(screen.queryByRole('button', { name: /Sign off/ })).toBeNull();
  expect(screen.getByText(/Never medicine, alcohol, tobacco or vapes/)).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /^(Food and drink|Household|Personal care|Hygiene)$/ })).toHaveLength(4);
});

it('flags a nearby rider without alerts even if a different rider has them', async () => {
  api.answers.admin_launch_checklist = { data: {
    ...checks, accepts_cash: false,
    riders: { approved: 2, with_alerts: 1, near_and_free: 1, near_with_alerts: 0, near_with_cash_room: 0 },
    todo: ['SHOP_ALERTS', 'RIDER_NEAR_ALERTS', 'CASH_DISABLED'],
  }, error: null };
  await open('grocery');
  expect(screen.getByText(/^To do: riders, 1 of 2 registered for alerts/)).toBeTruthy();
  expect(screen.getByText('To do: cash on delivery enabled for this shop')).toBeTruthy();
  expect(screen.queryByText(/^Ready: riders/)).toBeNull();
});

it('says that a checklist could not be read, and reads it again', async () => {
  api.answers.admin_launch_checklist = { data: null, error: { message: 'offline' } };
  const { container } = render(<ShopChecks shop={shop} service="grocery" onSaved={async () => {}} />);
  const details = container.querySelector('details') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  api.answers.admin_launch_checklist = { data: checks, error: null };
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/^To do: shop alerts/)).toBeTruthy();
});

it('reviews exactly the version on the screen, and offers nothing for a prescription item', async () => {
  api.answers.admin_shop_products = { data: [product({}), product({ id: 'p2', name: 'Made-up tablets', prescription: true })], error: null };
  await open('pharmacy');
  expect(screen.getByText(/Needs a prescription, so it is never sold/)).toBeTruthy();
  expect(screen.queryByLabelText('Choose Made-up tablets')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Food and drink' })).toBeNull();
  const hygiene = screen.getByRole('button', { name: 'Hygiene' }) as HTMLButtonElement;
  expect(hygiene.disabled).toBe(true);
  api.answers.admin_review_products = { error: { message: 'PRODUCT_CHANGED' } };
  fireEvent.click(screen.getByLabelText('Choose Sun cream'));
  fireEvent.click(hygiene);
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('was changed just now'), 'error'));
  expect(api.rpc).toHaveBeenCalledWith('admin_review_products', { p_restaurant_id: 's1', p_products: [{ id: 'p1', version: 'v1' }], p_category: 'hygiene' });
});

it('reviews several ticked products at once, and leaves the others alone', async () => {
  api.answers.admin_shop_products = { data: [product({}), product({ id: 'p2', name: 'Rice', version: 'v2' }), product({ id: 'p3', name: 'Tea', version: 'v3' })], error: null };
  await open('grocery');
  fireEvent.click(screen.getByLabelText('Choose Rice'));
  fireEvent.click(screen.getByLabelText('Choose Tea'));
  fireEvent.click(screen.getByLabelText('Choose Sun cream'));
  fireEvent.click(screen.getByLabelText('Choose Sun cream'));
  expect(screen.getByText('2 chosen:')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Food and drink' }));
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.stringMatching(/^Review saved\. Now ask the owner to choose Mark available now/), 'success'));
  expect(api.rpc).toHaveBeenCalledWith('admin_review_products', { p_restaurant_id: 's1', p_products: [{ id: 'p2', version: 'v2' }, { id: 'p3', version: 'v3' }], p_category: 'food_drink' });
});

it('cannot sign off an unidentified licence after receiving a missing or older checklist', async () => {
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('never sent');
  for (const licence_document_id of [null, undefined]) {
    api.answers.admin_launch_checklist = { data: { ...checks, licence_document_id }, error: null };
    await open('pharmacy');
    const sign = screen.getByRole('button', { name: 'Sign off papers' }) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    fireEvent.click(sign);
    expect(prompt).not.toHaveBeenCalled();
    expect(api.rpc).not.toHaveBeenCalledWith('admin_sign_off_pharmacy', expect.anything());
    cleanup();
    api.rpc.mockClear();
  }
});

it('warns when the licence changes and never resubmits a sign-off after refreshing it', async () => {
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('Reviewed original');
  const saved = vi.fn(async () => {});
  await open('pharmacy', {}, saved);
  api.answers.admin_sign_off_pharmacy = { error: { message: 'LICENCE_CHANGED' } };
  api.answers.admin_launch_checklist = { data: { ...checks, licence_document_id: 'document-2' }, error: null };

  fireEvent.click(screen.getByRole('button', { name: 'Sign off papers' }));
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('Review the latest document'), 'error'));
  expect(saved).toHaveBeenCalledOnce();
  expect(api.rpc.mock.calls.filter(([name]) => name === 'admin_sign_off_pharmacy')).toEqual([
    ['admin_sign_off_pharmacy', { p_restaurant_id: 's1', p_reference: 'Reviewed original', p_licence_document_id: 'document-1' }],
  ]);

  prompt.mockReturnValue('Reviewed replacement');
  api.answers.admin_sign_off_pharmacy = { error: null };
  fireEvent.click(screen.getByRole('button', { name: 'Sign off papers' }));
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith('Signed off.', 'success'));
  expect(api.rpc).toHaveBeenCalledWith('admin_sign_off_pharmacy', {
    p_restaurant_id: 's1', p_reference: 'Reviewed replacement', p_licence_document_id: 'document-2',
  });
});

it('signs off only with a note of what was checked, and needs a reason to take it back', async () => {
  const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('  ').mockReturnValueOnce(null).mockReturnValue(' Folder 1 ');
  const saved = vi.fn(async () => {});
  await open('pharmacy', {}, saved);
  const button = screen.getByRole('button', { name: 'Sign off papers' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(api.rpc).not.toHaveBeenCalledWith('admin_sign_off_pharmacy', expect.anything());
  fireEvent.click(button);
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(api.rpc).toHaveBeenCalledWith('admin_sign_off_pharmacy', { p_restaurant_id: 's1', p_reference: 'Folder 1', p_licence_document_id: 'document-1' });
  cleanup();
  api.rpc.mockClear();
  await open('pharmacy', { signed_off: true });
  fireEvent.click(screen.getByRole('button', { name: 'Take back sign-off' }));
  await waitFor(() => expect(api.rpc).toHaveBeenCalledWith('admin_withdraw_pharmacy_sign_off', { p_restaurant_id: 's1', p_reason: 'Folder 1' }));
  expect(prompt.mock.lastCall?.[0]).toContain('hidden from customers at once');
  expect(prompt.mock.calls[0][0]).toContain('Read the pharmacy licence first');
});
