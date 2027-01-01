type Table = 'menu_sections' | 'menu_items';
type Page = { data: unknown; error: unknown; count: number | null };
type Read = (table: Table, from: number, to: number) => PromiseLike<Page>;
type Section = { id: string; restaurant_id: string; name: string; sort_order: number };
type Item = Section & {
  section_id: string; description: string; image: string; price_egp: number;
  flags: string[]; is_available: boolean; restock_at?: string | null;
};

const PAGE_SIZE = 1000;

/**
 * Each request orders by (sort_order, id) and asks for an exact count. A server
 * may cap rows below the requested range. Advance by what arrived, and never
 * mistake a short response, a changed count or a repeated row for a full menu.
 */
async function pages<T extends Section>(restaurantId: string, table: Table, read: Read): Promise<T[]> {
  const rows: T[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  do {
    const { data, error, count } = await read(table, rows.length, rows.length + PAGE_SIZE - 1);
    if (error !== null || !Array.isArray(data) || count === null || !Number.isSafeInteger(count) || count < 0 ||
        (total !== undefined && total !== count) || data.length > PAGE_SIZE ||
        rows.length + data.length > count || (!data.length && rows.length < count)) {
      throw new Error('Incomplete menu page');
    }
    total = count;
    for (const row of data) {
      const previous = rows.at(-1);
      if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id) ||
          row.restaurant_id !== restaurantId || typeof row.name !== 'string' || !Number.isInteger(row.sort_order) ||
          (previous && (row.sort_order < previous.sort_order ||
            (row.sort_order === previous.sort_order && row.id <= previous.id)))) {
        throw new Error('Invalid menu row or sort order');
      }
      ids.add(row.id);
      rows.push(row);
    }
  } while (rows.length < total);
  return rows;
}

/** Both editors publish sections and products together, only after both reads are complete. */
export async function menuSnapshot<S extends Section, I extends Item>(restaurantId: string, read: Read) {
  const [sections, items] = await Promise.all([
    pages<S>(restaurantId, 'menu_sections', read),
    pages<I>(restaurantId, 'menu_items', read),
  ]);
  const ids = new Set(sections.map(section => section.id));
  for (const item of items) {
    if (!ids.has(item.section_id) || !Number.isInteger(item.price_egp) || item.price_egp <= 0 ||
        typeof item.description !== 'string' || typeof item.image !== 'string' || typeof item.is_available !== 'boolean' ||
        !Array.isArray(item.flags) || item.flags.some(flag => typeof flag !== 'string') ||
        (item.restock_at != null && (typeof item.restock_at !== 'string' || !Number.isFinite(Date.parse(item.restock_at))))) {
      throw new Error('Invalid menu item');
    }
  }
  return { sections, items };
}
