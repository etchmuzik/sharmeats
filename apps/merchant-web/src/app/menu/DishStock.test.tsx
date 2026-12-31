import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { MenuItem } from '@/lib/types';
import { DishStock } from './DishStock';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
const dish = { id: 'dish', name: 'Grilled fish', is_available: true, restock_at: null } as MenuItem;

it('uses a server-clock duration and requires readback when a kitchen update loses its response', async () => {
  rpc.mockReset().mockRejectedValue(new Error('Transport closed'));
  const saved = { ...dish, is_available: false, restock_at: '2030-07-01T11:00:00Z' };
  const refresh = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce([saved]);
  const { rerender } = render(<DishStock item={dish} refresh={refresh} />);
  fireEvent.click(screen.getByText('In stock'));
  const start = screen.getByRole('button', { name: 'Set restock timer' });
  fireEvent.change(screen.getByLabelText('Sold out for (minutes)'), { target: { value: '45' } });
  fireEvent.click(start);
  fireEvent.click(start);
  const check = await screen.findByRole('button', { name: 'Check stock' });
  expect(screen.queryByRole('button', { name: 'Set restock timer' })).toBeNull();
  fireEvent.click(check);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  rerender(<DishStock item={saved} refresh={refresh} />);
  expect(await screen.findByText(/Current stock verified · Sold out/)).toBeVisible();
  expect(screen.getByText(/Restocks/)).toHaveTextContent('Cairo');
  expect(rpc).toHaveBeenCalledExactlyOnceWith('merchant_set_menu_item_available', { p_item_id: 'dish', p_available: false, p_duration_minutes: 45 });
});

it('clears a prior timer when an employee chooses manual restocking and shows a conflicting result', async () => {
  rpc.mockReset().mockResolvedValue({ error: { message: 'Write interrupted' } });
  const timed = { ...dish, is_available: false, restock_at: '2030-07-01T11:00:00Z' };
  render(<DishStock item={timed} refresh={async () => [timed]} />);
  fireEvent.click(screen.getByText(/Restocks/));
  fireEvent.click(screen.getByRole('button', { name: 'Keep sold out until I restock' }));
  expect(await screen.findByText(/requested change was not confirmed/)).toBeVisible();
  expect(rpc).toHaveBeenCalledExactlyOnceWith('merchant_set_menu_item_available', { p_item_id: 'dish', p_available: false });
});

it('says why a pharmacy product that nobody reviewed stays off sale', async () => {
  rpc.mockReset().mockResolvedValue({ error: { message: 'PRODUCT_REVIEW_REQUIRED' } });
  const cream = { ...dish, name: 'Sun cream', is_available: false };
  render(<DishStock item={cream} refresh={async () => [cream]} />);
  fireEvent.click(screen.getByText('Sold out'));
  fireEvent.click(screen.getByRole('button', { name: 'Mark available now' }));
  expect(await screen.findByText(/Our team reviews this product before it can go on sale/)).toBeVisible();
});
