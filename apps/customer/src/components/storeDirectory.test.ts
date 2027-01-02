import { describe, expect, it } from 'vitest';
import type { StoreCatalogue } from '../data/supabase/storeCatalogues';
import { catalogueParams, storeLinks } from './storeDirectory';
import { storeMarks } from './storeMarks';
import en from '../i18n/locales/en.json';
import de from '../i18n/locales/de.json';
import ar from '../i18n/locales/ar.json';
import itLocale from '../i18n/locales/it.json';
import ru from '../i18n/locales/ru.json';

const rows: StoreCatalogue[] = [
  { store: 'groceries', count: 1159, edition: 'g' },
  { store: 'pharmacy', count: 176, edition: 'p' },
  { store: 'market', count: 476, edition: 'm' },
];
const t = (key: string) => en[key as keyof typeof en];

describe('store directory', () => {
  it('orders the published entries without creating another store or duplicating stock', () => {
    const links = storeLinks(rows, t);
    expect(links.map(l => l.mark)).toEqual(['market', 'groceries', 'bakery', 'pharmacy']);
    expect(links.map(catalogueParams)).toEqual([
      { store: 'market' }, { store: 'groceries' }, { store: 'groceries', department: 'bakery' }, { store: 'pharmacy' },
    ]);
    expect(links[1].row).toBe(links[2].row);
    expect(storeLinks(rows.slice(1), t).map(l => l.mark)).toEqual(['market', 'pharmacy']);
    expect(storeLinks([], t)).toEqual([]);
  });

  it('matches store names in each locale and never offers withdrawn or unrelated entries', () => {
    for (const dictionary of [en, de, ar, itLocale, ru]) {
      const local = (key: string) => dictionary[key as keyof typeof en];
      for (const { mark } of storeLinks(rows, local)) {
        expect(storeLinks(rows, local, local('retail.' + mark + 'Name')).map(x => x.mark)).toContain(mark);
      }
    }
    expect(storeLinks(rows, t, '  مَخْبُوزَات  ').map(l => l.mark)).toEqual(['bakery']);
    expect(storeLinks(rows, t, 'Pizza')).toEqual([]);
    expect(storeLinks(rows.slice(1), t, 'Bakery')).toEqual([]);
    expect(storeLinks([rows[0]], t, 'pharmacy')).toEqual([]);
  });

  it('reuses the original 3D storefront and basket and gives the other entries their own artwork', () => {
    const artwork = storeLinks(rows, t).map(l => storeMarks[l.mark]);
    expect(new Set(artwork).size).toBe(4);
    expect(artwork.map(source => String(source).split('/').pop())).toEqual([
      'openStore.png', 'basket.png', 'bakery.png', 'pharmacy.png',
    ]);
  });
});
