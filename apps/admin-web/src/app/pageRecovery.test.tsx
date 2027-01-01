// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OpsOrder } from '@/lib/types';
import OpsPage from './page';

const reads = vi.hoisted(() => ({ session: vi.fn(), users: vi.fn(), orders: vi.fn(), drivers: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  auth: { getSession: reads.session },
  from: (table: string) => {
    const query = { select: () => query, eq: () => query, not: () => query, abortSignal: () => query, single: () => reads.users(),
      maybeSingle: async () => ({ data: null, error: null }),
      order: () => table === 'orders' ? reads.orders() : reads.drivers() };
    return query;
  },
}) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('./DispatchBoard', () => ({ DispatchBoard: ({ initialOrders }: { initialOrders: OpsOrder[] }) =>
  <p>Board with {initialOrders.map(order => order.short_code).join(',')}</p> }));

const good = {
  session: { data: { session: { user: { id: 'ops' } } }, error: null },
  users: { data: { role: 'dispatcher', display_name: 'Ops' }, error: null },
  orders: { data: [{ id: 'o1', short_code: 'FIRST1' }], error: null },
  drivers: { data: [], error: null },
};
const names = ['session', 'users', 'orders', 'drivers'] as const;
// What the database answered when the order handoff check got stuck: a sign-in only moments old is refused once.
const refused = { data: null, error: { code: 'PGRST303', message: 'JWT issued at future' }, status: 401 };
// One second at a time, so the page can react to each answer as it would on a real clock.
const wait = async (ms: number) => {
  for (let passed = 0; passed <= ms; passed += 1_000) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - passed)); });
};
beforeEach(() => {
  vi.useFakeTimers();
  for (const name of names) reads[name].mockReset().mockResolvedValue(good[name]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it.each(['users', 'orders', 'drivers'] as const)('opens the dispatch board by itself after one failed first read (%s)', async name => {
  reads[name].mockResolvedValueOnce(refused);
  render(<OpsPage />);
  await wait(0);
  expect(screen.getByText(/trying again automatically/i)).toBeTruthy();
  await wait(5_000);
  expect(screen.getByText('Board with FIRST1')).toBeTruthy();
});

it.each(names)('opens the dispatch board by itself when the first read never answers or throws (%s)', async name => {
  reads[name].mockImplementationOnce(() => new Promise(() => {})).mockRejectedValueOnce(new Error('Connection reset'));
  render(<OpsPage />);
  await wait(40_000);
  expect(screen.getByText('Board with FIRST1')).toBeTruthy();
});

it('does not keep retrying an account that has no access', async () => {
  reads.users.mockResolvedValue({ data: { role: 'customer', display_name: 'Guest' }, error: null });
  render(<OpsPage />);
  await wait(60_000);
  expect(screen.getByRole('heading', { name: 'Not authorized' })).toBeTruthy();
  expect(reads.users).toHaveBeenCalledOnce();
});
