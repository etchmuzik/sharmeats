import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MerchantOrder } from '@/lib/types';
import { MerchantLanguageProvider } from './MerchantLanguage';
import DashboardPage from './page';

const reads = vi.hoisted(() => ({ staff: vi.fn(), orders: vi.fn(), session: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  auth: { getSession: reads.session },
  from: (table: string) => {
    const query = { select: () => query, eq: () => query, in: () => query, or: () => query, abortSignal: () => query,
      order: () => table === 'merchant_staff' ? reads.staff() : reads.orders() };
    return query;
  },
}) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock('./MerchantShell', () => ({ MerchantShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, MerchantBrand: () => null }));
vi.mock('./OrderQueue', () => ({ OrderQueue: ({ initialOrders }: { initialOrders: MerchantOrder[] }) =>
  <p>Board with {initialOrders.map(order => order.short_code).join(',')}</p> }));
vi.mock('./BusyPrep', () => ({ BusyPrep: () => null }));
vi.mock('./ManualIntake', () => ({ ManualIntake: () => null }));
vi.mock('./ServiceHours', () => ({ ServiceHours: () => null }));
vi.mock('./TierStatusCard', () => ({ TierStatusCard: () => null }));
vi.mock('./StatementsCard', () => ({ StatementsCard: () => null }));
vi.mock('./TodayStrip', () => ({ TodayStrip: () => null }));
vi.mock('./ScorecardCard', () => ({ ScorecardCard: () => null }));
vi.mock('./onboarding/BusinessPapers', () => ({ PapersCard: () => null }));

const staff = { data: [{ restaurant_id: 'm1', staff_role: 'manager', restaurants: { name: 'Cafe', is_open: true, is_active: true,
  onboarding_status: 'approved', onboarding_rejection_reason: null } }], error: null };
const orders = { data: [{ id: 'o1', short_code: 'FIRST1', status: 'placed' }], error: null };
// What the database answered when the order handoff check got stuck: a sign-in only moments old is refused once.
const refused = { data: null, error: { code: 'PGRST303', message: 'JWT issued at future' }, status: 401 };
const never = () => new Promise(() => {});
// One second at a time, so the page can react to each answer as it would on a real clock.
const wait = async (ms: number) => {
  for (let passed = 0; passed <= ms; passed += 1_000) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - passed)); });
};

beforeEach(() => {
  vi.useFakeTimers();
  reads.session.mockReset().mockResolvedValue({ data: { session: { user: { id: 'cook' } } }, error: null });
  reads.staff.mockReset().mockResolvedValue(staff);
  reads.orders.mockReset().mockResolvedValue(orders);
});
afterEach(() => vi.useRealTimers());
const open = () => render(<MerchantLanguageProvider><DashboardPage /></MerchantLanguageProvider>);

it.each(['staff', 'orders'] as const)('opens the board by itself after one failed first read (%s)', async read => {
  reads[read].mockResolvedValueOnce(refused);
  open();
  await wait(0);
  expect(screen.getByRole('heading', { name: 'Could not load the order board' })).toBeVisible();
  expect(screen.getByText(/trying again automatically/i)).toBeVisible();
  await wait(5_000);
  expect(screen.getByText('Board with FIRST1')).toBeVisible();
});

it.each(['session', 'staff', 'orders'] as const)('opens the board by itself when the first read never answers (%s)', async read => {
  reads[read].mockImplementationOnce(never);
  open();
  await wait(20_000);
  expect(screen.getByText('Board with FIRST1')).toBeVisible();
});

it('keeps trying through a long outage without a press', async () => {
  reads.staff.mockResolvedValue(refused);
  open();
  await wait(10 * 60_000);
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  reads.staff.mockResolvedValue(staff);
  await wait(15_000);
  expect(screen.getByText('Board with FIRST1')).toBeVisible();
});

it('still opens on a connection slower than the first time limit', async () => {
  const slow = <T,>(value: T) => () => new Promise<T>(resolve => setTimeout(() => resolve(value), 12_000));
  reads.staff.mockImplementation(slow(staff));
  reads.orders.mockImplementation(slow(orders));
  open();
  await wait(60_000);
  expect(screen.getByText('Board with FIRST1')).toBeVisible();
});
