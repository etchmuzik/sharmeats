import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSwitch, MerchantLanguageProvider } from '../MerchantLanguage';
import { MenuManager } from './MenuManager';

const rpc = vi.fn();
vi.mock('./ShopStockNote', () => ({ ShopStockNote: () => null }));
const directInsert = vi.fn();
const toast = vi.fn();

const sections = [
  {
    id: 'section-1',
    restaurant_id: 'restaurant-1',
    name: 'Mains',
    sort_order: 7,
  },
];

const readPage = vi.fn();
function selectResult(table: string) {
  return table === 'menu_sections'
    ? { data: sections, error: null }
    : { data: [], error: null };
}

const from = vi.fn((table: string) => ({
  select: vi.fn(() => ({
    eq: vi.fn(() => ({
      order() { return this; },
      range: async (start: number, end: number) => readPage(table, start, end),
    })),
  })),
  insert: directInsert,
}));

vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ from, rpc }),
}));

vi.mock('../Toast', () => ({
  useToast: () => ({ toast }),
}));

describe('MenuManager locked append paths', () => {
  beforeEach(() => {
    from.mockClear();
    readPage.mockReset().mockImplementation((table: string) => {
      const page = selectResult(table);
      return { ...page, count: page.data.length };
    });
    rpc.mockReset();
    rpc.mockResolvedValue({ data: 'new-id', error: null });
    directInsert.mockReset();
    directInsert.mockResolvedValue({ data: null, error: null });
    toast.mockReset();
  });

  it('does not replace a verified menu with a truncated list, even if a reload fails after 1,000 rows', async () => {
    const product = { restaurant_id: 'restaurant-1', section_id: 'section-1', description: '', image: '', flags: [],
      is_available: true, price_egp: 60, sort_order: 0, restock_at: null };
    let version = 'Original';
    readPage.mockImplementation((table: string, start: number, end: number) => {
      if (table === 'menu_sections') return { data: sections, error: null, count: 1 };
      if (version === 'Incomplete' && start === 1000) throw new Error('Connection lost');
      const count = version === 'Incomplete' ? 1214 : 2;
      const length = Math.min(count - start, end - start + 1, 500);
      return { count, error: null, data: Array.from({ length }, (_, i) => ({
        ...product, id: String(start + i).padStart(4, '0'), name: version + (start + i),
      })) };
    });
    render(<MenuManager restaurantId="restaurant-1" editable />);
    await screen.findByLabelText('Choices for Original1');
    version = 'Incomplete';
    fireEvent(window, new Event('focus'));
    await screen.findByRole('alert');
    expect(readPage).toHaveBeenCalledWith('menu_items', 1000, 1999);
    expect(screen.getByLabelText('Choices for Original1')).toBeInTheDocument();
    expect(screen.queryByLabelText('Choices for Incomplete0')).not.toBeInTheDocument();
    version = 'Recovered';
    fireEvent.click(screen.getByRole('button', { name: 'Check menu' }));
    await screen.findByLabelText('Choices for Recovered1');
    expect(screen.queryByLabelText('Choices for Original1')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('preserves an open menu draft when staff switch from English to Arabic', async () => {
    localStorage.clear();
    render(<MerchantLanguageProvider><LanguageSwitch /><MenuManager restaurantId="restaurant-1" editable /></MerchantLanguageProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /^Item$/i }));
    fireEvent.change(screen.getByLabelText(/Item name/), { target: { value: 'Grilled fish' } });
    fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
    expect(await screen.findByLabelText(/اسم الصنف/)).toHaveValue('Grilled fish');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('appends a section through the transactional RPC instead of a direct table insert', async () => {
    render(<MenuManager restaurantId="restaurant-1" editable />);

    fireEvent.click(await screen.findByRole('button', { name: /Add section/i }));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('append_merchant_menu_section', {
        p_restaurant_id: 'restaurant-1',
        p_name: 'New section',
      }),
    );
    expect(directInsert).not.toHaveBeenCalled();
  });

  it('appends an item through the transactional RPC without sending a stale client sort order', async () => {
    render(<MenuManager restaurantId="restaurant-1" editable />);

    fireEvent.click(await screen.findByRole('button', { name: /^Item$/i }));
    fireEvent.change(screen.getByLabelText(/Item name/i), {
      target: { value: 'Grilled fish' },
    });
    fireEvent.change(screen.getByLabelText('Price (EGP)'), {
      target: { value: '240' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('append_merchant_menu_item', {
        p_restaurant_id: 'restaurant-1',
        p_section_id: 'section-1',
        p_name: 'Grilled fish',
        p_description: '',
        p_price_egp: 240,
        p_image: '',
        p_flags: [],
        p_is_available: true,
      }),
    );
    expect(directInsert).not.toHaveBeenCalled();
  });
});
