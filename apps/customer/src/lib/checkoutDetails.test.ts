import { describe, expect, it } from 'vitest';
import type { Address } from '../data/types';
import { addressKind, changeOptions, instructionsFor, meetingPointKey } from './checkoutDetails';
import { cashTenderForTotal } from './cashChange';

const street: Address = { id: 'a', label: 'Flat', kind: 'street' };
const hotel: Address = { id: 'h', label: 'Hotel', kind: 'hotel', handoff: 'lobby' };
const beach: Address = { id: 'b', label: 'Beach', kind: 'beach_pin' };
const draft = { addressId: 'a', note: 'Gate 5', preference: 'leave_at_door' } as const;

describe('delivery instructions', () => {
  it('only carries preferences and entry instructions for the confirmed address', () => {
    expect(instructionsFor(street, draft)).toEqual(draft);
    for (const destination of [hotel, beach, { ...street, id: 'next' }, null]) {
      expect(instructionsFor(destination, draft)).toEqual({
        addressId: destination?.id ?? null, preference: null, note: '',
      });
    }
  });
  it('does not send a hidden preference even if an address has changed type', () => {
    expect(instructionsFor({ ...hotel, id: 'a' }, draft).preference).toBeNull();
    expect(instructionsFor({ ...beach, id: 'a' }, draft).preference).toBeNull();
  });
  it('uses the actual handoff without assuming a missing hotel handoff', () => {
    expect(meetingPointKey(hotel)).toBe('address.lobby');
    expect(meetingPointKey({ ...hotel, handoff: 'reception' })).toBe('address.reception');
    expect(meetingPointKey({ ...hotel, handoff: 'poolside' })).toBe('address.poolside');
    expect(meetingPointKey({ ...hotel, handoff: undefined })).toBeNull();
    expect(meetingPointKey(beach)).toBe('address.meetAtPin');
    expect(meetingPointKey(street)).toBeNull();
  });
  it('only accepts known route kinds', () => {
    expect(addressKind('street')).toBe('street');
    expect(addressKind('beach_pin')).toBe('beach_pin');
    expect(addressKind('other')).toBe('hotel');
  });
});

describe('cash options', () => {
  it.each([30, 100, 101, 550, 1600])('offers two usable change requests for EGP %d', total => {
    const choices = changeOptions(total);
    expect(new Set(choices).size).toBe(2);
    for (const amount of choices) {
      expect(amount).toBeGreaterThan(total);
      expect(cashTenderForTotal(String(amount), total)).toEqual({
        kind: 'valid', tenderEgp: amount, changeEgp: amount - total,
      });
    }
  });
  it('offers no notes before a payable quote', () => {
    expect(changeOptions(0)).toEqual([]);
    expect(changeOptions(Number.NaN)).toEqual([]);
  });
});
