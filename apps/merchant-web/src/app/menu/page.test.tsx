import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import MerchantMenuPage from './page';
import { resolveBrands } from '@/lib/brands';

const loadBrands = vi.hoisted(() => vi.fn());
const manager = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(location.search) }));
vi.mock('@/lib/brands', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/brands')>(), loadBrands }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) } }),
}));
vi.mock('./MenuManager', () => ({ MenuManager: (props: unknown) => { manager(props); return <p>menu editor</p>; } }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
afterEach(() => { cleanup(); manager.mockReset(); window.history.replaceState(null, '', '/'); });

const view = () => render(<MerchantLanguageProvider><MerchantMenuPage /></MerchantLanguageProvider>);
const membership = (onboarding_status: string, staff_role: string) => ({
  restaurant_id: 'r1', staff_role, restaurants: { name: 'Fixture Grill', onboarding_status, onboarding_rejection_reason: null, is_open: false, is_active: false },
});

it('lets an owner write the menu while the application waits', async () => {
  for (const status of ['submitted', 'rejected']) {
    loadBrands.mockResolvedValue(resolveBrands([membership(status, 'owner')]));
    view();
    expect(await screen.findByText('menu editor')).toBeTruthy();
    expect(manager).toHaveBeenLastCalledWith({ restaurantId: 'r1', editable: true });
    expect(screen.getByText(/only after your restaurant is approved/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to your application' }).getAttribute('href')).toBe('/');
    cleanup();
  }
});

it('keeps prices and structure closed to a staff login, and the page closed to everyone else', async () => {
  loadBrands.mockResolvedValue(resolveBrands([membership('submitted', 'staff')]));
  view();
  await screen.findByText('menu editor');
  expect(manager).toHaveBeenLastCalledWith({ restaurantId: 'r1', editable: false });
  cleanup();
  loadBrands.mockResolvedValue(resolveBrands([]));
  view();
  expect(await screen.findByText(/unlocks once your restaurant is approved/)).toBeTruthy();
});

const live = { ...membership('live', 'staff'), restaurant_id: 'live' };
const pickup = {
  ...membership('submitted', 'manager'), restaurant_id: 'pickup',
  restaurants: { ...membership('submitted', 'manager').restaurants, name: 'Sharm Eats Market', zone: 'sharks_bay', vertical_id: 'grocery', merchant_type: 'own_brand' },
};

it('targets the linked pending pickup and never displays the live restaurant editor', async () => {
  window.history.replaceState(null, '', '/menu?brand=pickup');
  loadBrands.mockResolvedValue(resolveBrands([live, pickup]));
  view();
  expect(await screen.findByRole('heading', { name: 'Sharm Eats Market · Sharks Bay' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to your application' })).toHaveAttribute('href', '/?brand=pickup');
  expect(screen.getByText(/reviewed products in stock at this location/)).toBeVisible();
  expect(manager).toHaveBeenCalledExactlyOnceWith({ restaurantId: 'pickup', editable: true });
});

it.each(['?brand=unknown', '?brand=', '?brand=live&brand=pickup'])('refuses ambiguous or inaccessible menu targets %s', async suffix => {
  window.history.replaceState(null, '', '/menu' + suffix);
  loadBrands.mockResolvedValue(resolveBrands([live, pickup]));
  view();
  expect(await screen.findByText(/branch is unavailable/)).toBeVisible();
  expect(manager).not.toHaveBeenCalled();
});

it('keeps the live role separate and links to the pending pickup from an unscoped menu visit', async () => {
  loadBrands.mockResolvedValue(resolveBrands([pickup, live]));
  view();
  expect(await screen.findByRole('link', { name: /Sharm Eats Market · Sharks Bay.*Under review/ })).toHaveAttribute('href', '/?brand=pickup');
  expect(manager).toHaveBeenLastCalledWith({ restaurantId: 'live', editable: false });
});
