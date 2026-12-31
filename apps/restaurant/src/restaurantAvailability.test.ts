import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { brandToggleErrorKey } from './operationalErrors';
import { setKitchenOpen, setRestaurantOpen, type KitchenBrand } from './orders';

const { single } = vi.hoisted(() => ({ single: vi.fn() }));
vi.mock('./supabase', () => ({
  getSupabase: () => ({
    from(table: string) {
      expect(table).toBe('restaurants');
      return {
        update: ({ is_open }: { is_open: boolean }) => ({
          eq: (column: string, id: string) => ({
            select: (columns: string) => ({
              single: () => single(column, id, is_open, columns),
            }),
          }),
        }),
      };
    },
  }),
}));

const brand = (id: string, isOpen: boolean): KitchenBrand => ({
  restaurantId: id, name: id, shortName: id, staffRole: 'manager', isOpen,
});

describe('kitchen intake changes', () => {
  it('confirms only returned states and preserves separate refusal reasons for each brand', async () => {
    const hidden = { code: '23514', message: 'PARTNER_HIDDEN' };
    const noMenu = { code: '23514', message: 'MENU_EMPTY' };
    single.mockResolvedValueOnce({ data: { id: 'A', is_open: true } })
      .mockResolvedValueOnce({ error: hidden }).mockResolvedValueOnce({ error: noMenu });
    const result = await setKitchenOpen([brand('A', false), brand('B', false), brand('C', false)], true);
    expect(single).toHaveBeenCalledWith('id', 'A', true, 'id, is_open');
    expect([...result.confirmed]).toEqual(['A']);
    expect(result.failed.map(({ brand, reason }) => [brand.name, brandToggleErrorKey(reason, true)]))
      .toEqual([['B', 'home.openHidden'], ['C', 'home.openMenu']]);
  });

  it('counts a confirmed pause only for an open brand and never retries a lost response', async () => {
    single.mockClear().mockResolvedValueOnce({ data: { id: 'A', is_open: false } })
      .mockRejectedValueOnce(new Error('Connection lost'));
    const result = await setKitchenOpen([brand('A', true), brand('B', false), brand('C', true)], false);
    expect(single.mock.calls).toEqual([
      ['id', 'A', false, 'id, is_open'], ['id', 'C', false, 'id, is_open'],
    ]);
    expect([...result.confirmed]).toEqual(['A']);
    expect(result.failed.map(f => f.brand.restaurantId)).toEqual(['C']);
  });

  it.each([null, { id: 'B', is_open: false }, { id: 'A', is_open: true }])(
    'does not claim a pause without matching confirmation %j', async data => {
      single.mockResolvedValueOnce({ data });
      await expect(setRestaurantOpen('A', false)).rejects.toThrow('Unconfirmed restaurant status');
    },
  );

  it.each([
    ['PARTNER_HIDDEN', 'home.openHidden'],
    ['APPROVAL_REQUIRED', 'home.openApproval'],
    ['MERCHANT_LOGIN_REQUIRED', 'home.openLogin'],
    ['KYC_INCOMPLETE', 'home.openDocuments'],
    ['MENU_EMPTY', 'home.openMenu'],
    ['TERMS_REQUIRED', 'home.openTerms'],
    ['PAYOUT_REQUIRED', 'home.openPayout'],
  ])('localizes %s only when opening', (message, key) => {
    const error = { code: '23514', message };
    const cause = brandToggleErrorKey(error, true);
    expect(cause).toBe(key);
    expect(translate('ar', cause)).toMatch(/[\u0600-\u06ff]/);
    expect(translate('en', cause)).not.toContain(message);
    expect(brandToggleErrorKey(error, false)).toBe('home.toggleUnconfirmed');
  });

  it('distinguishes role denial from an unspecified constraint or network problem', () => {
    expect(brandToggleErrorKey({ code: '23514', message: 'MANAGER_REQUIRED: is_open' }, false)).toBe('home.permissionDenied');
    expect(brandToggleErrorKey({ code: '42501' }, true)).toBe('home.permissionDenied');
    for (const error of [null, { code: '23514' }, { code: '23514', message: 'PAYOUT_REQUIRED plus diagnostics' },
      { code: 'PGRST116' }, new Error('Network request failed')]) {
      expect(brandToggleErrorKey(error, true)).toBe('home.toggleUnconfirmed');
    }
  });
});
