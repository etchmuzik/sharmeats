export const MARKETING_EVENTS = new Set(['campaign', 'cart_reminder', 'reorder_reminder']);

// RPCs and insert().select() are subject to PostgREST's response limit.
// Use a stable token-id cursor so an installation removed on page one doesn't
// cause the first installation on page two to be skipped.
export const TARGET_PAGE = 500;

export async function collectAudience<T extends { id: string }>(
  page: (after: string | null, size: number) => Promise<T[]>,
): Promise<T[]> {
  const audience: T[] = [];
  let after: string | null = null;
  while (true) {
    const rows: T[] = await page(after, TARGET_PAGE);
    if (!rows.length) return audience;
    for (const row of rows) {
      if (!row.id || (after && row.id <= after)) throw new Error('Invalid audience cursor');
      after = row.id;
      audience.push(row);
    }
    if (rows.length < TARGET_PAGE) return audience;
  }
}
