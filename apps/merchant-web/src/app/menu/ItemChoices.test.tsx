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
