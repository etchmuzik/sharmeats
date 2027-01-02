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

export async function listStoreProducts(store: Storefront): Promise<StoreProduct[]> {
  if (!isCatalogueStore(store)) return [];
  const catalogue = (await listStoreCatalogues()).find(c => c.store === store);
  if (!catalogue) return [];
  const sb = getSupabase();
  const seen = new Set<string>();
  const items: StoreProduct[] = [];
  let after = -1;
  // A category can cross several pages. A changed or withdrawn edition
  // must not leave a partial catalogue on screen.
  while (items.length < catalogue.count) {
    const { data, error } = await sb.rpc('store_catalogue_products', {
      p_store: store, p_edition: catalogue.edition, p_after: after,
    });
    if (error) throw error;
    if (!data?.length || items.length + data.length > catalogue.count) throw new Error('Catalogue changed');
    for (const row of data) {
      if (row.store !== store || !Number.isSafeInteger(row.position) || row.position <= after ||
          !row.sku || seen.has(row.sku) || !Number.isSafeInteger(row.price_egp) || row.price_egp < 1 ||
          !row.name || !row.unit || !row.section || !row.section_ar || !row.description || !row.description_ar) {
        throw new Error('Invalid catalogue product');
      }
      const image = /^[0-9a-f]{64}\.(webp|jpg|png)$/.test(row.photo ?? '')
        ? sb.storage.from('retail-media').getPublicUrl('products/' + row.photo, {
            transform: { width: 440, height: 440, resize: 'contain', quality: 82 },
          }).data.publicUrl : '';
      items.push({
        sku: row.sku, name: row.name, unit: row.unit, section: row.section,
        sectionAr: row.section_ar, description: row.description, descriptionAr: row.description_ar,
        priceEgp: row.price_egp, image,
      });
      seen.add(row.sku);
      after = row.position;
    }
  }
  return items;
}
