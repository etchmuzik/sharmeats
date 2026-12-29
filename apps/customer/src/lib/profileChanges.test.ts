import { expect, it } from 'vitest';
import type { User } from '../data/types';
import { contactChanges, profileConfirmed } from './profileChanges';

const profile: User = {
  id: 'buyer', phone: '', displayName: 'Buyer', email: 'buyer@example.org',
  createdAt: 1, preferredCurrency: 'EGP', locale: 'en', allergyProfile: ['eggs'],
};

it('clears a stored email explicitly and omits untouched contact fields', () => {
  expect(contactChanges(profile, 'Buyer', '   ')).toEqual({ email: null });
  expect(contactChanges(profile, 'New', ' buyer@example.org ')).toEqual({ displayName: 'New' });
  expect(contactChanges({ ...profile, email: undefined }, 'Buyer', '')).toEqual({});
  expect(profileConfirmed(profile, { ...profile, email: undefined }, { email: null })).toBe(true);
  expect(profileConfirmed(profile, profile, { email: null })).toBe(false);
});

it('confirms only the requested allergies returned for the same account', () => {
  expect(profileConfirmed(profile, { ...profile, id: 'other' }, { allergyProfile: ['eggs'] })).toBe(false);
  expect(profileConfirmed(profile, profile, { allergyProfile: [] })).toBe(false);
  expect(profileConfirmed(profile, { ...profile, allergyProfile: [] }, { allergyProfile: [] })).toBe(true);
  expect(profileConfirmed(profile, { ...profile, allergyProfile: ['nuts', 'eggs'] },
    { allergyProfile: ['eggs', 'nuts'] })).toBe(true);
});
