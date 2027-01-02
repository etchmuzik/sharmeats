import { beforeEach, expect, it, vi } from 'vitest';
import { isCatalogueStore, listStoreCatalogues, listStoreProductNames, listStoreProducts } from './storeCatalogues';

const rpc = vi.hoisted(() => vi.fn());
const getPublicUrl = vi.hoisted(() => vi.fn((path: string) => ({ data: { publicUrl: 'preview/' + path } })));
vi.mock('./client', () => ({
  getSupabase: () => ({ rpc, storage: { from: (bucket: string) => {
    expect(bucket).toEqual('retail-media');
    return { getPublicUrl };
  } } }),
}));
const summary = { store: 'groceries', edition: 'v1', product_count: 1159 };
const photo = 'a'.repeat(64) + '.jpg';
const product = (position: number) => ({
  store: 'groceries', position, sku: 'item-' + position, price_egp: 8, name: 'Tea', unit: '50 g',
  section: 'Drinks', section_ar: 'مشروبات', description: 'Black tea', description_ar: 'شاي أسود', photo,
});
beforeEach(() => { rpc.mockReset(); getPublicUrl.mockClear(); });

it('uses published stores only and rejects inherited keys, duplicates and empty stores', async () => {
  expect(isCatalogueStore('__proto__')).toBe(false);
  expect(isCatalogueStore('constructor')).toBe(false);
  rpc.mockResolvedValue({ data: [summary, summary, { ...summary, store: 'private' },
    { ...summary, store: 'market', product_count: 0 }] });
  expect(await listStoreCatalogues()).toEqual([{ store: 'groceries', edition: 'v1', count: 1159 }]);
  expect(await listStoreProducts('market')).toEqual([]);
  expect(rpc.mock.calls.every(call => call[0] === 'list_store_catalogues')).toBe(true);
});

it('pages through the same edition and shows only supported product photos', async () => {
  const rows = Array.from({ length: 1159 }, (_, i) => ({ ...product(i), photo: i ? '../unknown' : photo }));
  rpc.mockImplementation((name: string, params?: { p_after: number }) =>
    name === 'list_store_catalogues' ? { data: [summary] } :
      { data: rows.slice(params!.p_after + 1, params!.p_after + 251) });
  const result = await listStoreProducts('groceries');
  expect(result).toHaveLength(1159);
  expect(result[0]).toMatchObject({ image: 'preview/products/' + photo, sectionAr: 'مشروبات' });
  expect(result[1158]).toMatchObject({ sku: 'item-1158', image: '', descriptionAr: 'شاي أسود' });
  expect(getPublicUrl).toHaveBeenCalledTimes(1);
  expect(rpc.mock.calls.slice(1)).toEqual([-1, 249, 499, 749, 999].map(p_after =>
    ['store_catalogue_products', { p_after, p_store: 'groceries', p_edition: 'v1' }]));
});

it('discards withdrawn, repeated and mixed pages', async () => {
  for (const next of [[], [product(0)], [{ ...product(1), sku: 'item-0' }], [{ ...product(1), store: 'pharmacy' }]]) {
    rpc.mockResolvedValueOnce({ data: [summary] }).mockResolvedValueOnce({ data: [product(0)] })
      .mockResolvedValueOnce({ data: next });
    await expect(listStoreProducts('groceries')).rejects.toThrow();
  }
});

it('projects only public names, SKU and units for discovery, across every page without building photo URLs', async () => {
  const rows = Array.from({ length: 251 }, (_, i) => product(i));
  const signal = new AbortController().signal;
  rpc.mockImplementation((name, { p_after }) => ({
    select(fields: string) {
      expect(name).toBe('store_catalogue_products');
      expect(fields).toBe('store,position,sku,name,unit');
      return { abortSignal: (s: AbortSignal) => {
        expect(s).toBe(signal);
        return { data: rows.slice(p_after + 1, p_after + 251) };
      } };
    },
  }));
  const matches = await listStoreProductNames([{ store: 'groceries', count: rows.length, edition: 'frozen' }], signal);
  expect(matches).toHaveLength(251);
  expect(matches[250]).toEqual({ store: 'groceries', sku: 'item-250', name: 'Tea', unit: '50 g' });
  expect(rpc.mock.calls.map(args => args[1])).toEqual([-1, 249].map(p_after => ({
    p_after, p_store: 'groceries', p_edition: 'frozen',
  })));
  expect(getPublicUrl).not.toHaveBeenCalled();
});

it('rejects partial search indexes and makes no calls after cancellation', async () => {
  const rows = [{ store: 'groceries', edition: 'frozen', count: 2 }] as const;
  const request = new AbortController();
  rpc.mockImplementation(() => ({ select: () => ({ abortSignal: () => ({ data: [product(0)] }) }) }));
  await expect(listStoreProductNames([...rows], request.signal)).rejects.toThrow();
  expect(rpc).toHaveBeenCalledTimes(2);
  request.abort();
  await expect(listStoreProductNames([...rows], request.signal)).rejects.toThrow();
  expect(rpc).toHaveBeenCalledTimes(2);
});
