import type { Address, AddressKind, DropoffPreference } from '../data/types';

export const addressKinds = ['hotel', 'street', 'beach_pin'] as const;
export function addressKind(value?: string): AddressKind {
  return value === 'street' || value === 'beach_pin' ? value : 'hotel';
}

export function meetingPointKey(address: Address) {
  if (address.kind === 'beach_pin') return 'address.meetAtPin';
  if (address.kind === 'hotel' && address.handoff) {
    return { lobby: 'address.lobby', poolside: 'address.poolside', reception: 'address.reception' }[address.handoff];
  }
  return null;
}

export type DeliveryInstructions = {
  addressId: string | null;
  note: string;
  preference: DropoffPreference | null;
};

// Derive these synchronously. A render after switching addresses must never
// show or submit another door's instructions, even before effects run.
export function instructionsFor(address: Address | null, draft: DeliveryInstructions): DeliveryInstructions {
  if (!address || draft.addressId !== address.id) {
    return { addressId: address?.id ?? null, note: '', preference: null };
  }
  return draft.preference === 'leave_at_door' && address.kind !== 'street'
    ? { ...draft, preference: null } : draft;
}

export function changeOptions(total: number): number[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const nextHundred = (Math.floor(total / 100) + 1) * 100;
  return [nextHundred, nextHundred + 100];
}
