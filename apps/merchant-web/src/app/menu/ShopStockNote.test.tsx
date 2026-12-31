import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import type { MenuItem } from '@/lib/types';
import { ShopStockNote } from './ShopStockNote';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
beforeEach(() => { localStorage.clear(); rpc.mockReset(); });
const note = (items: MenuItem[]) => <MerchantLanguageProvider><ShopStockNote restaurantId="r1" items={items} /></MerchantLanguageProvider>;

it('tells a shop which products are its turn, and reads again when the menu changes', async () => {
  rpc.mockResolvedValue({ data: { service: 'grocery', unreviewed_products: 3, reviewed_off_sale: 2, options_sold_out: 1 }, error: null });
  const { rerender } = render(note([]));
  expect(await screen.findByText('Reviewed and off sale: 2. Open each one you have in stock and choose Mark available now.')).toBeVisible();
  expect(screen.getByText(/a required choice is sold out: 1/)).toBeVisible();
  expect(screen.getByText('Waiting for our review: 3.')).toBeVisible();
  rpc.mockResolvedValue({ data: { service: 'grocery', unreviewed_products: 0, reviewed_off_sale: 0, options_sold_out: 0 }, error: null });
  rerender(note([]));
  await waitFor(() => expect(screen.queryByText(/Reviewed and off sale/)).toBeNull());
  expect(screen.getByText(/takes it off sale until we review it again/)).toBeVisible();
});

it('says nothing to a restaurant and asks only once', async () => {
  rpc.mockResolvedValue({ data: { priced_items: 4 }, error: null });
  const { rerender, container } = render(note([]));
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  rerender(note([]));
  await waitFor(() => expect(container.textContent).toBe(''));
  expect(rpc).toHaveBeenCalledTimes(1);
});
