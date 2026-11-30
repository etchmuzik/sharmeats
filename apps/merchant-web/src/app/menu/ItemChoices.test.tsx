import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ItemChoices } from './ItemChoices';
import { LanguageSwitch, MerchantLanguageProvider } from '../MerchantLanguage';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks }));
const stored = {
  id: 'size', name: 'Size', style: 'size', required: true, min_select: 1, max_select: 1, sort_order: 0,
  modifier_options: [{ id: 'large', name: 'Large', sort_order: 0, is_available: true, is_default: false, price_delta_egp: 10 }],
};
beforeEach(() => {
  localStorage.clear();
  mocks.rpc.mockReset().mockResolvedValue({ error: null });
  const query = { select: () => query, eq: () => query, order: () => query, then: (resolve: (v: unknown) => void) => resolve({ data: [structuredClone(stored)], error: null }) };
  mocks.from.mockReturnValue(query);
});

it('lets kitchen staff take one add-on out of stock without permitting group or price changes', async () => {
  render(<ItemChoices itemId="burger" itemName="Burger" editable={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Choices for Burger' }));
  fireEvent.click(await screen.findByRole('button', { name: 'In stock · Large' }));
  expect(mocks.rpc).toHaveBeenCalledWith('merchant_set_modifier_option_available', { p_option_id: 'large', p_available: false });
  expect(screen.queryByText('Edit group')).not.toBeInTheDocument();
  await screen.findByText('Size');
});

it('edits the existing choice in Arabic without overwriting its current stock or replacing its ID', async () => {
  render(<MerchantLanguageProvider><LanguageSwitch /><ItemChoices itemId="burger" itemName="Burger" editable /></MerchantLanguageProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  fireEvent.click(screen.getByRole('button', { name: 'اختيارات Burger' }));
  fireEvent.click(await screen.findByRole('button', { name: 'تعديل المجموعة' }));
  fireEvent.change(screen.getByLabelText('فرق السعر (ج.م.)'), { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: 'حفظ المجموعة' }));
  expect(mocks.rpc).toHaveBeenCalledWith('merchant_save_modifier_group', {
    p_item_id: 'burger', p_group_id: 'size', p_name: 'Size', p_style: 'size', p_required: true, p_min_select: 1, p_max_select: 1,
    p_options: [{ id: 'large', name: 'Large', is_default: false, price_delta_egp: 15 }],
  });
  await screen.findByText('Size');
});

it('retains a failed new group and retries the exact group and option IDs', async () => {
  mocks.rpc.mockResolvedValueOnce({ error: { message: 'connection interrupted' } });
  render(<ItemChoices itemId="burger" itemName="Burger" editable />);
  fireEvent.click(screen.getByRole('button', { name: 'Choices for Burger' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add choice group' }));
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Extras' } });
  fireEvent.change(screen.getByLabelText('Choice name'), { target: { value: 'Cheese' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save group' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Save group' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
  expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  await screen.findByText('Size');
});

it('schedules an explicit restoration and lets staff replace it with an indefinite pause in Arabic', async () => {
  let option = { ...stored.modifier_options[0], restock_at: null as string | null };
  const query = { select: () => query, eq: () => query, order: () => query, then: (resolve: (v: unknown) => void) => resolve({
    data: [{ ...stored, modifier_options: [option] }], error: null,
  }) };
  mocks.from.mockReturnValue(query);
  mocks.rpc.mockImplementation(async (_name: string, args: { p_available: boolean; p_duration_minutes?: number }) => {
    option = { ...option, is_available: args.p_available, restock_at: args.p_duration_minutes ? new Date(Date.now() + args.p_duration_minutes * 60_000).toISOString() : null };
    return { error: null };
  });
  render(<MerchantLanguageProvider><LanguageSwitch /><ItemChoices itemId="burger" itemName="Burger" editable={false} /></MerchantLanguageProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Choices for Burger' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restock timer · Large' }));
  fireEvent.change(screen.getByLabelText('Sold out for (minutes)'), { target: { value: '45' } });
  const earliest = Date.now() + 45 * 60_000;
  fireEvent.click(screen.getByRole('button', { name: 'Set timer' }));
  await screen.findByText(/Available again at/);
  expect(Date.parse(option.restock_at!)).toBeGreaterThanOrEqual(earliest);
  expect(Date.parse(option.restock_at!)).toBeLessThanOrEqual(Date.now() + 45 * 60_000);
  expect(mocks.rpc).toHaveBeenLastCalledWith('merchant_set_modifier_option_available', {
    p_option_id: 'large', p_available: false, p_duration_minutes: 45,
  });
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  fireEvent.click(screen.getByRole('button', { name: 'مؤقت التوفر · Large' }));
  fireEvent.click(screen.getByRole('button', { name: 'إبقاء الاختيار غير متوفر حتى أفعّله' }));
  await waitFor(() => expect(screen.queryByText(/يتوفر مرة أخرى/)).not.toBeInTheDocument());
  expect(mocks.rpc).toHaveBeenLastCalledWith('merchant_set_modifier_option_available', { p_option_id: 'large', p_available: false });
  expect(await screen.findByRole('button', { name: 'متوفر · Large' })).toHaveAttribute('aria-pressed', 'false');
});

it('saves a per-serving repeat limit only on extras, independently of the distinct selection limit', async () => {
  render(<ItemChoices itemId="burger" itemName="Burger" editable />);
  fireEvent.click(screen.getByRole('button', {name: 'Choices for Burger'}));
  fireEvent.click(await screen.findByText('Edit group'));
  expect(screen.queryByLabelText('Maximum servings per item')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Presentation'), { target: { value: 'addons' } });
  fireEvent.change(screen.getByLabelText('Maximum servings per item'), { target: { value: '3' } });
  fireEvent.click(screen.getByText('Save group'));
  expect(mocks.rpc).toHaveBeenCalledWith('merchant_save_modifier_group', expect.objectContaining({
    p_max_select: 1, p_options: [expect.objectContaining({ id: 'large', price_delta_egp: 10, max_quantity: 3 })],
  }));
  await screen.findByText('Size');
});

it('confirms a committed add-on stock change after a lost reply and failed read without another write', async () => {
  let missingRead = false;
  let available = true;
  const query = { select: () => query, eq: () => query, order: () => query, then: (resolve: (v: unknown) => void) => {
    if (missingRead) return resolve({ data: null, error: { message: 'Offline' } });
    resolve({ data: [{ ...stored, modifier_options: [{ ...stored.modifier_options[0], is_available: available }] }], error: null });
  } };
  mocks.from.mockReturnValue(query);
  mocks.rpc.mockImplementation(async () => { available = false; missingRead = true; throw new Error('Response lost'); });
  render(<ItemChoices itemId="burger" itemName="Burger" editable={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Choices for Burger' }));
  const stock = await screen.findByRole('button', { name: 'In stock · Large' });
  fireEvent.click(stock);
  fireEvent.click(stock);
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByRole('button', { name: 'In stock · Large' })).toBeNull();
  missingRead = false;
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: 'In stock · Large' })).toHaveAttribute('aria-pressed', 'false');
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('merchant_set_modifier_option_available', { p_option_id: 'large', p_available: false });
});
