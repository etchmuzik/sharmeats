/** Stable secondary order by ID at each call site prevents gaps on equal rank. */
export async function catalogPages<T>(
  read: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  const size = 250;
  for (;;) {
    const { data, error } = await read(rows.length, rows.length + size - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < size) return rows;
  }
}

/** UUID lists in the request URL must also stay short, even for large stores. */
export async function groupedReads<T>(ids: string[], read: (group: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 120) {
    const batch: Promise<T[]>[] = [];
    for (let j = i; j < Math.min(i + 120, ids.length); j += 30) {
      batch.push(read(ids.slice(j, j + 30)));
    }
    for (const group of await Promise.all(batch)) rows.push(...group);
  }
  return rows;
}
