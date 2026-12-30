// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RestaurantEditor } from './RestaurantEditor';

const { from, toast } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn() }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./RestaurantAccess', () => ({ RestaurantAccess: () => null, RESTAURANT_REFUSED: {} }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ from }) }));
afterEach(() => { cleanup(); from.mockReset(); });

it('follows saved visibility without extra reads and drops the first venue’s menu on switch', async () => {
  const section = { id: 'section', restaurant_id: 'first', name: 'Mains', sort_order: 0 };
  const dish = { id: 'item', restaurant_id: 'first', section_id: 'section', name: 'TEST', is_available: true,
    price_egp: 9, description: '', image: '', flags: [], sort_order: 0 };
  from.mockImplementation((table: string) => ({
    select: () => ({
      eq: (_column: string, id: string) => ({
        order: () => id === 'first'
          ? Promise.resolve({ data: table === 'menu_sections' ? [section] : [dish], error: null })
          : new Promise(() => {}),
      }),
    }),
  }));
  const editor = (id: string, visible: boolean) => (
    <RestaurantEditor
      restaurant={{
        id, name: 'QA', slug: id, description: '', cuisine_label: '', cuisines: [], is_active: visible,
        cover_image: '', logo: null, zone: 'naama', rating: 0, rating_count: 0, prep_time_low: 5, prep_time_high: 10,
        delivery_fee_egp: 25, min_order_egp: 50, tourist_safe: false, is_open: false, is_open_24h: false,
        featured: false, featured_manual: false, promo: null,
      }}
      onSaved={vi.fn()} onDeleted={vi.fn()}
    />
  );
  const { rerender } = render(editor('first', false));
  await screen.findByText('TEST');
  fireEvent.click(screen.getByRole('button', { name: 'Visible in app' }));
  expect(screen.queryByRole('status')).toBeNull();
  rerender(editor('first', true));
  expect(screen.getByRole('status').textContent).toContain('test entries');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false);
  expect(from.mock.calls).toEqual([['menu_sections'], ['menu_items']]);
  rerender(editor('second', true));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByText('TEST')).toBeNull();
  expect(screen.getByText('Loading menu…')).toBeTruthy();
});
