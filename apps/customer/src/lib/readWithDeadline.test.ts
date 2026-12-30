import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readWithDeadline } from './readWithDeadline';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each(['price', 'route'])('keeps a stalled %s check out of a later successful quote', async (stalled) => {
  let finish!: (n: number) => void;
  const pending = new Promise<number>(resolve => { finish = resolve; });
  const render = vi.fn();
  const retry = vi.fn();
  const first = readWithDeadline(() => Promise.all([
    stalled === 'price' ? pending : Promise.resolve(210),
    stalled === 'route' ? pending : Promise.resolve(22),
  ])).then(render, retry);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(retry).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await first;
  expect(retry).toHaveBeenCalledTimes(1);
  expect(render).not.toHaveBeenCalled();
  await readWithDeadline(() => Promise.all([Promise.resolve(250), Promise.resolve(31)])).then(render);
  finish(5);
  await vi.runAllTimersAsync();
  expect(render.mock.calls).toEqual([[[250, 31]]]);
});

it('discards a late open result when a fresh availability read reports closed', async () => {
  let finish!: (open: boolean) => void;
  const apply = vi.fn();
  const old = readWithDeadline(() => new Promise<boolean>(resolve => { finish = resolve; }))
    .then(apply, () => apply(null));
  await vi.advanceTimersByTimeAsync(15_000);
  await old;
  await readWithDeadline(async () => false).then(apply);
  finish(true);
  await vi.runAllTimersAsync();
  expect(apply.mock.calls).toEqual([[null], [false]]);
});

it('releases the timer on address change and ignores a late slot failure', async () => {
  let fail!: (err: Error) => void;
  const controller = new AbortController();
  const slots = readWithDeadline(() => new Promise<never>((_, reject) => { fail = reject; }), controller.signal);
  controller.abort();
  await expect(slots).rejects.toThrow('cancelled');
  expect(vi.getTimerCount()).toBe(0);
  const nextRead = vi.fn(async () => []);
  await expect(readWithDeadline(nextRead, controller.signal)).rejects.toThrow('cancelled');
  expect(nextRead).not.toHaveBeenCalled();
  fail(new Error('late result'));
  await vi.runAllTimersAsync();
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves real errors and clears deadlines for normal replies and synchronous exceptions', async () => {
  const expected = new Error('address lookup failed');
  await expect(readWithDeadline(() => { throw expected; })).rejects.toBe(expected);
  await expect(readWithDeadline(async () => { throw expected; })).rejects.toBe(expected);
  await expect(readWithDeadline(async () => null)).resolves.toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
