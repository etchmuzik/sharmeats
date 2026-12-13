import { describe, expect, it } from 'vitest';
import { EMPTY_DROPOFF_DRAFT, dropoffForAddress, editDropoff } from './dropoffDraft';
import type { DropoffPreference } from '../data/types';

const ALL: DropoffPreference[] = ['hand_to_me', 'leave_at_door', 'meet_outside', 'no_bell', 'call_on_arrival'];
const HOTEL: DropoffPreference[] = ['hand_to_me', 'meet_outside', 'no_bell', 'call_on_arrival'];

describe('delivery instructions follow the chosen address', () => {
  it('keeps instructions while the same address stays selected', () => {
    let draft = editDropoff(EMPTY_DROPOFF_DRAFT, 'villa', { preference: 'leave_at_door' });
    draft = editDropoff(draft, 'villa', { note: 'Gate code 4411' });
    expect(dropoffForAddress(draft, 'villa', ALL)).toEqual({ preference: 'leave_at_door', note: 'Gate code 4411' });
  });

  it('drops the old address instructions after switching addresses', () => {
    const draft = editDropoff(EMPTY_DROPOFF_DRAFT, 'villa', { preference: 'call_on_arrival', note: 'Gate code 4411' });
    expect(dropoffForAddress(draft, 'hotel', HOTEL)).toEqual({ preference: null, note: '' });
  });

  it('does not bring them back when the customer switches back', () => {
    let draft = editDropoff(EMPTY_DROPOFF_DRAFT, 'villa', { note: 'Gate code 4411' });
    draft = editDropoff(draft, 'hotel', { note: 'Room 212' });
    expect(dropoffForAddress(draft, 'hotel', HOTEL)).toEqual({ preference: null, note: 'Room 212' });
    expect(dropoffForAddress(draft, 'villa', ALL)).toEqual({ preference: null, note: '' });
  });

  it('starts a fresh draft on the first edit for a new address', () => {
    const draft = editDropoff(
      editDropoff(EMPTY_DROPOFF_DRAFT, 'villa', { preference: 'no_bell', note: 'Gate code 4411' }),
      'hotel',
      { preference: 'meet_outside' },
    );
    expect(draft).toEqual({ addressId: 'hotel', preference: 'meet_outside', note: '' });
  });

  it('drops a preference the address kind does not offer', () => {
    const draft = editDropoff(EMPTY_DROPOFF_DRAFT, 'a1', { preference: 'leave_at_door', note: 'Lobby' });
    expect(dropoffForAddress(draft, 'a1', HOTEL)).toEqual({ preference: null, note: 'Lobby' });
  });

  it('shows nothing while no address is selected', () => {
    const draft = editDropoff(EMPTY_DROPOFF_DRAFT, 'villa', { note: 'Gate code 4411' });
    expect(dropoffForAddress(draft, null, ALL)).toEqual({ preference: null, note: '' });
  });
});
