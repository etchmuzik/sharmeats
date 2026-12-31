import { expect, it } from 'vitest';
import { joinLink, joinMessage, linkIsOpen, loginMessage, phoneOfLogin, signInProblem, signUpLink, signUpMessage, startLink, type LoginStatus } from './loginLinks';

const token = 'a1b2'.repeat(10);
const status = (more: Partial<LoginStatus>): LoginStatus => ({ record_id: 'd1', profile_id: 'p1', signed_in_at: null, link_state: null, link_expires_at: null, ...more });

it('keeps the secret after the #, where no server sees it', () => {
  for (const kind of ['driver', 'restaurant'] as const) {
    const link = new URL(startLink(kind, token, true));
    expect(link.origin + link.pathname + link.search).toBe('https://sharmeats.com/start/?lang=ar');
    expect(link.hash).toBe(`#${kind}=${token}`);
  }
});

it('writes the whole message in both languages, with the link alone on its line', () => {
  for (const kind of ['driver', 'restaurant'] as const) for (const ar of [true, false]) {
    const text = loginMessage(kind, token, ar);
    expect(text.split('\n')).toContain(startLink(kind, token, ar));
    expect(text).toMatch(/1\. [\s\S]*2\. [\s\S]*3\. /);
    expect(text).not.toMatch(/undefined|null/);
  }
});

it('shares public sign-up pages that carry nothing private', () => {
  expect(signUpLink('driver', true)).toBe('https://sharmeats.com/ar/join/driver');
  expect(signUpLink('restaurant', false)).toBe('https://sharmeats.com/join/restaurant');
  for (const kind of ['driver', 'restaurant'] as const) for (const ar of [true, false]) {
    expect(signUpMessage(kind, ar)).toContain(signUpLink(kind, ar));
    expect(signUpMessage(kind, ar)).not.toContain('#');
  }
  for (const ar of [true, false]) expect(joinMessage(ar).split('\n')).toContain(joinLink(ar));
});

it('says who has not signed in, also after a newer login was made', () => {
  const before = '2026-01-01T00:00:00Z';
  expect(signInProblem()).toBeNull();
  expect(signInProblem(status({}))).toMatch(/^Never signed in/);
  expect(signInProblem(status({ signed_in_at: before }))).toBeNull();
  expect(signInProblem(status({ signed_in_at: before, link_state: 'used' }))).toBeNull();
  for (const link_state of ['sent', 'opened', 'expired', 'cancelled'] as const) {
    expect(signInProblem(status({ signed_in_at: before, link_state }))).toMatch(/^Not signed in/);
  }
  expect([null, 'sent', 'opened', 'used', 'expired', 'cancelled'].map(s => linkIsOpen(status({ link_state: s as LoginStatus['link_state'] })))).toEqual([false, true, true, false, false, false]);
});

it('takes a WhatsApp number only from a login made out of one', () => {
  expect(phoneOfLogin('owner-201000000000@owners.sharmeats.online')).toBe('201000000000');
  expect(phoneOfLogin('01000000000@sharmeats.com')).toBe('01000000000');
  expect(phoneOfLogin('owner@example.invalid')).toBeNull();
});
