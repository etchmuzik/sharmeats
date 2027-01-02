import { getSupabase } from './client';
import { storefronts, type Storefront } from '../../lib/ownedStorefronts';

// Public reference products have no warehouse, inventory, cart or checkout ID.
export type StoreCatalogue = { store: Storefront; count: number; edition: string };
export type StoreProduct = {
  sku: string; name: string; section: string; sectionAr: string; unit: string;
  priceEgp: number; image: string; description: string; descriptionAr: string;
};

export function isCatalogueStore(value: unknown): value is Storefront {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(storefronts, value);
}

export async function listStoreCatalogues(): Promise<StoreCatalogue[]> {
  const { data, error } = await getSupabase().rpc('list_store_catalogues');
  if (error) throw error;
  const catalogues: StoreCatalogue[] = [];
  for (const row of data ?? []) {
    if (!isCatalogueStore(row?.store) || !Number.isSafeInteger(row.product_count) || row.product_count < 1 ||
        typeof row.edition !== 'string' || !row.edition || catalogues.some(c => c.store === row.store)) continue;
    catalogues.push({ store: row.store, edition: row.edition, count: row.product_count });
  }
  return catalogues;
}

export type StoreProductName = Pick<StoreProduct, 'sku' | 'name' | 'unit'> & { store: Storefront };
type ProductRow = StoreProductName & {
  position: number; section: string; section_ar: string; price_egp: number;
  photo: string | null; description: string; description_ar: string;
};

// The RPC's 250-row limit is inside the function. Filtering its result with
// ilike would silently miss later pages, including most of Grocery.
async function readEdition<T>(catalogue: StoreCatalogue, map: (row: ProductRow) => T, namesOnly = false, signal?: AbortSignal) {
  const { store, edition, count } = catalogue;
  const sb = getSupabase();
  const seen = new Set<string>();
  const items: T[] = [];
  let after = -1;
  while (items.length < count) {
    if (signal?.aborted) throw new Error('Read cancelled');
    const rpc = sb.rpc('store_catalogue_products', { p_store: store, p_edition: edition, p_after: after });
    const request = namesOnly ? rpc.select('store,position,sku,name,unit') : rpc;
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw error;
    if (!data?.length || items.length + data.length > count) throw new Error('Catalogue changed');
    for (const row of data) {
      if (row.store !== store || !Number.isSafeInteger(row.position) || row.position <= after ||
          typeof row.sku !== 'string' || !row.sku || seen.has(row.sku) ||
          typeof row.name !== 'string' || !row.name || typeof row.unit !== 'string' || !row.unit) {
        throw new Error('Invalid catalogue product');
      }
      items.push(map(row));
      seen.add(row.sku);
      after = row.position;
    }
  }
  return items;
}

// No customer search text, product descriptions, photos or prices in Browse.
export async function listStoreProductNames(catalogues: StoreCatalogue[], signal: AbortSignal) {
  const groups = await Promise.all(catalogues.map(catalogue =>
    readEdition(catalogue, ({ store, sku, name, unit }) => ({ store, sku, name, unit }), true, signal)));
  return groups.flat();
}

export async function listStoreProducts(store: Storefront): Promise<StoreProduct[]> {
  if (!isCatalogueStore(store)) return [];
  const catalogue = (await listStoreCatalogues()).find(c => c.store === store);
  if (!catalogue) return [];
  const sb = getSupabase();
  return readEdition(catalogue, row => {
    if (!Number.isSafeInteger(row.price_egp) || row.price_egp < 1 ||
        !row.section || !row.section_ar || !row.description || !row.description_ar) {
      throw new Error('Invalid catalogue product');
    }
    const image = /^[0-9a-f]{64}\.(webp|jpg|png)$/.test(row.photo ?? '')
      ? sb.storage.from('retail-media').getPublicUrl('products/' + row.photo, {
          transform: { width: 440, height: 440, resize: 'contain', quality: 82 },
        }).data.publicUrl : '';
    return {
      sku: row.sku, name: row.name, unit: row.unit, section: row.section,
      sectionAr: row.section_ar, description: row.description, descriptionAr: row.description_ar,
      priceEgp: row.price_egp, image,
    };
  });
}
