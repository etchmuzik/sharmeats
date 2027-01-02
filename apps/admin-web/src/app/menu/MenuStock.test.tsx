// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { MenuManager } from './MenuManager';
import { RestaurantEditor } from './RestaurantEditor';

const { from, toast } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn() }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./ShowClosed', () => ({ ShowClosed: () => null }));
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
        order() { return this; },
        range: () => id === 'first'
          ? Promise.resolve({ data: table === 'menu_sections' ? [section] : [dish], error: null, count: 1 })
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

it('keeps the last complete menu after a later page fails and replaces it only on a full retry', async () => {
  const row = { id: 's', restaurant_id: 'store', name: 'Shelf', sort_order: 1 };
  let version = 'Saved';
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    if (options?.method === 'POST') return new Response(null, { status: 201 });
    const url = new URL(String(input));
    if (url.pathname.endsWith('/menu_sections')) return Response.json([row], { headers: { 'content-range': '0-0/1' } });
    const index = Number(url.searchParams.get('offset'));
    if (index === 1 && version === 'Partial') return Response.json({ message: 'failed' }, { status: 400 });
    const item = { ...row, id: 'i' + index, name: version + index, section_id: row.id, image: '', description: '',
      flags: [], price_egp: 50, is_available: index === 1 };
    return Response.json([item], { status: 206, headers: { 'content-range': `${index}-${index}/2` } });
  });
  const db = createClient('http://127.0.0.1:54321', 'test-public-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: fetcher },
  });
  from.mockImplementation((table: string) => db.from(table));
  render(<MenuManager restaurantId="store" listed />);
  await screen.findByText('Saved1');
  expect(screen.queryByRole('status')).toBeNull();
  for (const [url, options] of fetcher.mock.calls) {
    const params = new URL(String(url)).searchParams;
    expect(params.get('order')).toBe('sort_order.asc,id.asc');
    expect(params.get('restaurant_id')).toBe('eq.store');
    expect(new Headers(options?.headers).get('prefer')).toContain('count=exact');
  }
  version = 'Partial';
  fireEvent.click(screen.getByRole('button', { name: /Add section/i }));
  await screen.findByRole('alert');
  expect(screen.getByText('Saved1')).toBeTruthy();
  expect(screen.queryByText('Partial0')).toBeNull();
  version = 'Recovered';
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Recovered1');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('Saved1')).toBeNull();
});
