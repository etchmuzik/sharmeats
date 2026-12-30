import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import MerchantMenuPage from './page';

const loadBrands = vi.hoisted(() => vi.fn());
const manager = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/brands', () => ({ loadBrands }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) } }),
}));
vi.mock('./MenuManager', () => ({ MenuManager: (props: unknown) => { manager(props); return <p>menu editor</p>; } }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
afterEach(() => { cleanup(); manager.mockReset(); });

const view = () => render(<MerchantLanguageProvider><MerchantMenuPage /></MerchantLanguageProvider>);
const membership = (onboarding_status: string, staff_role: string) => ({
  restaurant_id: 'r1', staff_role, restaurants: { name: 'Fixture Grill', onboarding_status, onboarding_rejection_reason: null, is_open: false, is_active: false },
});

it('lets an owner write the menu while the application waits', async () => {
  for (const status of ['submitted', 'rejected']) {
    loadBrands.mockResolvedValue({ brands: [], first: membership(status, 'owner') });
    view();
    expect(await screen.findByText('menu editor')).toBeTruthy();
    expect(manager).toHaveBeenLastCalledWith({ restaurantId: 'r1', editable: true });
    expect(screen.getByText(/only after your restaurant is approved/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to your application' }).getAttribute('href')).toBe('/');
    cleanup();
  }
});

it('keeps prices and structure closed to a staff login, and the page closed to everyone else', async () => {
  loadBrands.mockResolvedValue({ brands: [], first: membership('submitted', 'staff') });
  view();
  await screen.findByText('menu editor');
  expect(manager).toHaveBeenLastCalledWith({ restaurantId: 'r1', editable: false });
  cleanup();
  loadBrands.mockResolvedValue({ brands: [], first: undefined });
  view();
  expect(await screen.findByText(/unlocks once your restaurant is approved/)).toBeTruthy();
});
