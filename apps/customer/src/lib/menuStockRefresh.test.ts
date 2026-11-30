import { afterEach, expect, it, vi } from 'vitest';
import type { MenuItem } from '../data/types';
import { menuStockPollMs, nextMenuStockRead, unavailableStockChoices, watchMenuStock } from './menuStockRefresh';

afterEach(() => vi.useRealTimers());

const meal = {
  modifiers: [{ id: 'extras', options: [
    { id: 'cheese', name: 'Cheese', maxQuantity: 2, isAvailable: false, restockAt: '2026-11-30T09:00:05Z' },
    { id: 'basil', name: 'Basil', isAvailable: true },
  ] }],
} as MenuItem;

it('reads at a known add-on deadline and discovers RLS-hidden dishes with bounded refresh', () => {
  expect(nextMenuStockRead([meal], Date.parse('2026-11-30T09:00:00Z'))).toBe(5250);
  expect(nextMenuStockRead([], 0)).toBe(menuStockPollMs);
  expect(nextMenuStockRead([meal], Date.parse('2028-01-01'))).toBeGreaterThanOrEqual(1000);
});

it('identifies only unavailable or reduced choices for explicit removal, leaving the draft intact', () => {
  const extras = new Map([['cheese', 2], ['basil', 1], ['deleted', 1]]);
  expect(unavailableStockChoices(meal, { extras }).map(result => result.optionId)).toEqual(['cheese','deleted']);
  expect([...extras]).toEqual([['cheese',2],['basil',1],['deleted',1]]);
  expect(unavailableStockChoices(meal, { extras: new Map([['basil',2]]) })[0].name).toBe('Basil');
});

it('recovers after an outage, coalesces foreground reads, and discards replies after navigating away', async () => {
  vi.useFakeTimers();
  let finish!: (value: string) => void;
  const read = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('fresh')
    .mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
  const accept = vi.fn(() => 5000), fail = vi.fn();
  let paused = false;
  const view = watchMenuStock(read, accept, fail, () => paused);
  await vi.advanceTimersByTimeAsync(0);
  expect(fail).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(menuStockPollMs);
  expect(accept).toHaveBeenCalledWith('fresh');
  paused = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(2);
  paused = false;
  const pending = view.refresh();
  await view.refresh();
  expect(read).toHaveBeenCalledTimes(3);
  view.stop();
  finish('previous restaurant');
  await pending;
  await vi.advanceTimersByTimeAsync(menuStockPollMs);
  expect(accept).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
});
