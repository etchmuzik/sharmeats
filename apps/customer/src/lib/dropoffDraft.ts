import type { DropoffPreference } from '../data/types';

/**
 * Delivery instructions belong to the address they were written for. A gate code or
 * "leave at the door" for a villa means nothing at a hotel, so the draft remembers
 * which address it was written for and reads as empty for any other one.
 */
export interface DropoffDraft {
  addressId: string | null;
  preference: DropoffPreference | null;
  note: string;
}

export const EMPTY_DROPOFF_DRAFT: DropoffDraft = { addressId: null, preference: null, note: '' };

/**
 * The instructions to show and send for `addressId`. A preference the address kind
 * does not offer (for example "leave at door" at a hotel) is dropped, because the
 * customer can no longer see or clear it.
 */
export function dropoffForAddress(
  draft: DropoffDraft,
  addressId: string | null,
  offered: readonly DropoffPreference[],
): { preference: DropoffPreference | null; note: string } {
  if (!addressId || draft.addressId !== addressId) return { preference: null, note: '' };
  const preference = draft.preference && offered.includes(draft.preference) ? draft.preference : null;
  return { preference, note: draft.note };
}

/** Apply an edit for `addressId`, starting fresh when the draft was for another address. */
export function editDropoff(
  draft: DropoffDraft,
  addressId: string | null,
  patch: Partial<Pick<DropoffDraft, 'preference' | 'note'>>,
): DropoffDraft {
  const base = draft.addressId === addressId ? draft : { ...EMPTY_DROPOFF_DRAFT, addressId };
  return { ...base, ...patch, addressId };
}
