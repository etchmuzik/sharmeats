import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { Join } from './Join';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc, auth: { signOut: vi.fn() } }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('./MenuFiles', () => ({ MenuFiles: () => <p>Menu files box</p> }));
vi.mock('./Wizard', () => ({ Wizard: () => <h1>Tell us about your restaurant</h1> }));

const ayosha = {
  restaurant_id: 'r1', name: 'Ayosha Restaurant', zone: 'naama', zone_name: 'Naama Bay',
  address: 'Naama St', cuisine_label: 'Egyptian',
};

let myClaim: unknown[] = [];
beforeEach(() => {
  myClaim = [];
  rpc.mockReset();
  rpc.mockImplementation(async (name: string) => {
    if (name === 'my_restaurant_claim') return { data: myClaim, error: null };
    if (name === 'list_claimable_restaurants') return { data: [ayosha], error: null };
    if (name === 'request_restaurant_claim') {
      myClaim = [{ claim_id: 'c1', status: 'pending', restaurant_id: 'r1', restaurant_name: 'Ayosha Restaurant',
        decision_reason: null, created_at: '2026-12-13T08:00:00Z' }];
      return { data: 'c1', error: null };
    }
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});

const view = (onLinked = vi.fn()) =>
  render(<MerchantLanguageProvider><Join onLinked={onLinked} /></MerchantLanguageProvider>);

it('lets an owner find their listing, send a claim and see it waiting for review', async () => {
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Find my restaurant' }));
  fireEvent.click(await screen.findByRole('button', { name: /Ayosha Restaurant/ }));
  expect(screen.getByRole('heading', { name: 'Claim Ayosha Restaurant' })).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Send claim' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('full name');
  expect(rpc).not.toHaveBeenCalledWith('request_restaurant_claim', expect.anything());

  fireEvent.change(screen.getByLabelText('Your full name'), { target: { value: 'Amr Said' } });
  fireEvent.change(screen.getByLabelText('Your phone (+20…)'), { target: { value: '+201000000000' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Send claim' }));

  expect(await screen.findByRole('heading', { name: 'Your claim for Ayosha Restaurant is being checked' })).toBeVisible();
  expect(screen.getByText('Menu files box')).toBeVisible();
  expect(rpc).toHaveBeenCalledWith('request_restaurant_claim', expect.objectContaining({
    p_restaurant_id: 'r1', p_contact_name: 'Amr Said', p_claimant_role: 'owner',
  }));
});

it('shows why a claim was turned down and still offers both routes', async () => {
  myClaim = [{ claim_id: 'c1', status: 'rejected', restaurant_id: 'r1', restaurant_name: 'Ayosha Restaurant',
    decision_reason: 'We could not reach the restaurant.', created_at: '2026-12-13T08:00:00Z' }];
  view();
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not reach the restaurant.');
  fireEvent.click(screen.getByRole('button', { name: /isn.t listed/ }));
  expect(await screen.findByRole('heading', { name: 'Tell us about your restaurant' })).toBeVisible();
});

it('opens the dashboard once the claim is approved', async () => {
  myClaim = [{ claim_id: 'c1', status: 'approved', restaurant_id: 'r1', restaurant_name: 'Ayosha Restaurant',
    decision_reason: null, created_at: '2026-12-13T08:00:00Z' }];
  const onLinked = vi.fn();
  view(onLinked);
  await waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
});
