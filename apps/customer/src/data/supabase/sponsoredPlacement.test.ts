import { expect, it, vi } from 'vitest';
import { restaurantsRepo } from '../repositories/restaurants';
import { restaurantsRepoSupabase as live } from './restaurants';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getSupabase: () => ({ rpc }) }));

const row = { placement_id: 'booking', restaurant_id: 'venue', remaining_seconds: 120 };

it('sends only the slot for discovery and only an opaque booking ID and event for reporting', async () => {
  rpc.mockResolvedValue({ data: [row] });
  expect(await live.sponsored('home')).toEqual({ id: 'booking', restaurantId: 'venue', remainingSeconds: 120 });
  await live.recordSponsoredEvent('booking', 'view');
  await live.recordSponsoredEvent('booking', 'tap');
  expect(rpc.mock.calls).toEqual([
    ['active_sponsored_placement', { p_slot: 'home' }],
    ['record_sponsored_event', { p_placement_id: 'booking', p_event: 'view' }],
    ['record_sponsored_event', { p_placement_id: 'booking', p_event: 'tap' }],
  ]);
});

it('leaves fixture browsing unsponsored and rejects missing, malformed or ambiguous rows', async () => {
  expect(await restaurantsRepo.sponsored('home')).toBeNull();
  for (const data of [null, [], [null], [row, row], [{ ...row, restaurant_id: null }],
    [{ ...row, remaining_seconds: 0 }], [{ ...row, remaining_seconds: '60' }]]) {
    rpc.mockResolvedValueOnce({ data });
    expect(await live.sponsored('browse')).toBeNull();
  }
});
