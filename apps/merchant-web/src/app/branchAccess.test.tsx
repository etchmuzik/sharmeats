import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from './MerchantLanguage';
import DashboardPage from './page';

const rows = vi.hoisted(() => [
  { restaurant_id: 'live', staff_role: 'owner', restaurants: { name: 'Cafe', zone: 'naama', onboarding_status: 'approved', is_open: true, is_active: true } },
  { restaurant_id: 'a', staff_role: 'manager', restaurants: { name: 'Market', zone: 'hadaba', onboarding_status: 'submitted', is_open: false, is_active: false } },
  { restaurant_id: 'b', staff_role: 'manager', restaurants: { name: 'Market', zone: 'sharks_bay', onboarding_status: 'rejected', is_open: false, is_active: false } },
]);
const orderIds = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(location.search) }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) },
    from: (table: string) => {
      const query = {
        select: () => query, eq: () => query, or: () => query,
        in: (column: string, ids: string[]) => { orderIds(column, ids); return query; },
        order: async () => ({ data: table === 'merchant_staff' ? rows : [], error: null }),
      };
      return query;
    },
  }),
}));
vi.mock('./onboarding/ApplicationStatus', () => ({
  ApplicationStatus: ({ staff, navigation }: { staff: { restaurant_id: string; staff_role: string }; navigation: React.ReactNode }) =>
    <>{navigation}<p>{staff.restaurant_id} · {staff.staff_role}</p><input type="checkbox" /></>,
}));
vi.mock('./OrderQueue', () => ({ OrderQueue: () => <p>Live orders</p> }));
vi.mock('./BusyPrep', () => ({ BusyPrep: () => null }));
vi.mock('./ServiceHours', () => ({ ServiceHours: () => null }));
vi.mock('./TodayStrip', () => ({ TodayStrip: () => null }));
vi.mock('./ScorecardCard', () => ({ ScorecardCard: () => null }));
vi.mock('./TierStatusCard', () => ({ TierStatusCard: () => null }));
vi.mock('./StatementsCard', () => ({ StatementsCard: () => null }));
vi.mock('./onboarding/BusinessPapers', () => ({ PapersCard: () => null }));
vi.mock('./SignOutButton', () => ({ SignOutButton: () => null }));

const page = () => <MerchantLanguageProvider><DashboardPage /></MerchantLanguageProvider>;
const navigate = (url: string) => window.history.replaceState(null, '', url);
afterEach(() => { navigate('/'); orderIds.mockClear(); });

it('keeps pending branches out of the order queue and links each zone to its own application', async () => {
  render(page());
  expect(await screen.findByText('Live orders')).toBeVisible();
  expect(orderIds).toHaveBeenCalledExactlyOnceWith('restaurant_id', ['live']);
  expect(screen.getByRole('link', { name: /Market · Hadaba.*Under review/ })).toHaveAttribute('href', '/?brand=a');
  expect(screen.getByRole('link', { name: /Market · Sharks Bay.*Needs changes/ })).toHaveAttribute('href', '/?brand=b');
  expect(screen.getByRole('link', { name: 'Menu' })).toHaveAttribute('href', '/menu?brand=live');
});

it('switches applications immediately and clears the previous branch form even on the same page', async () => {
  navigate('/?brand=a');
  const { rerender } = render(page());
  expect(await screen.findByText('a · manager')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to order board' })).toHaveAttribute('href', '/');
  fireEvent.click(screen.getByRole('checkbox'));
  navigate('/?brand=b');
  rerender(page());
  expect(screen.queryByText('a · manager')).toBeNull();
  expect(screen.getByText('b · manager')).toBeVisible();
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  navigate('/?brand=unlinked');
  rerender(page());
  expect(screen.queryByText('b · manager')).toBeNull();
  expect(screen.getByText(/branch is unavailable/)).toBeVisible();
  expect(orderIds).not.toHaveBeenCalled();
});
