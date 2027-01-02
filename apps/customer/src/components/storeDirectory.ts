import type { StoreCatalogue } from '../data/supabase/storeCatalogues';
import { catalogSearchText } from '../lib/catalogSearch';
import { storefronts } from '../lib/ownedStorefronts';
import type { StoreMark } from './storeMarks';

const aliases: Record<StoreMark, string> = {
  market: 'market mart supermarket minimarket مارت ماركت سوبرماركت',
  groceries: 'grocery groceries بقالة البقالة خضار فاكهة',
  bakery: 'bakery bread pastries toast خبز عيش مخبز مخبوزات معجنات توست',
  pharmacy: 'pharmacy personal care صيدلية الصيدلية عناية',
};

export type StoreLink = { mark: StoreMark; row: StoreCatalogue };

// A department shortcut can only exist alongside its published parent.
// It never gets a store ID, independent stock, or a separate product count.
export function storeLinks(rows: StoreCatalogue[], t: (key: string) => string, query = ''): StoreLink[] {
  const links: StoreLink[] = [];
  const q = catalogSearchText(query);
  if (q.length === 1) return [];
  for (const mark of ['market', 'groceries', 'bakery', 'pharmacy'] as const) {
    const row = rows.find(r => r.store === (mark === 'bakery' ? 'groceries' : mark));
    if (!row) continue;
    if (q) {
      const name = mark === 'bakery' ? 'Sharm Eats Bakery' : storefronts[mark].name;
      const terms = [name, t('retail.' + mark + 'Name'), t('retail.' + mark + 'Hint'), aliases[mark]];
      if (!terms.some(term => catalogSearchText(term).includes(q))) continue;
    }
    links.push({ mark, row });
  }
  return links;
}

export function catalogueParams({ mark, row }: StoreLink) {
  return mark === 'bakery' ? { store: 'groceries', department: 'bakery' } : { store: row.store };
}
