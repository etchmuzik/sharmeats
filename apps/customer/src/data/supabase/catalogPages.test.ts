import { expect, it } from 'vitest';
import { catalogPages, groupedReads } from './catalogPages';

it.each([0, 249, 250, 999, 1000, 1001])('returns all %i records in order across page boundaries', async size => {
  const records = Array.from({ length: size }, (_, i) => i);
  expect(await catalogPages(async (from, to) => ({
    data: records.slice(from, to + 1), error: null,
  }))).toEqual(records);
});

it('never serves a truncated list on a later read failure', async () => {
  await expect(catalogPages(async from => from
    ? { data: null, error: new Error('offline') }
    : { data: Array(250).fill('item'), error: null })).rejects.toThrow('offline');
});

it('limits modifier requests to 30 ids and four concurrent reads', async () => {
  let active = 0;
  const ids = Array.from({ length: 1001 }, (_, i) => String(i));
  expect(await groupedReads(ids, async group => {
    expect(group.length).toBeLessThanOrEqual(30);
    expect(++active).toBeLessThanOrEqual(4);
    await Promise.resolve();
    active--;
    return group;
  })).toEqual(ids);
});
