import { describe, expect, it } from 'vitest';
import { changeCount, formatPairingInput, isCompletePairingCode, linkState, menyoErrorMessage } from './menyo';

describe('formatPairingInput', () => {
  it('formats progressively as the code is typed', () => {
    expect(formatPairingInput('7')).toBe('MENYO-7');
    expect(formatPairingInput('7kq4')).toBe('MENYO-7KQ4');
    expect(formatPairingInput('7kq4x')).toBe('MENYO-7KQ4-X');
    expect(formatPairingInput('menyo 7kq4 x9pd')).toBe('MENYO-7KQ4-X9PD');
  });
  it('maps look-alikes and drops what Menyo never generates', () => {
    expect(formatPairingInput('MENYO-OIL1-2345')).toBe('MENYO-0111-2345');
    expect(formatPairingInput('uuuu')).toBe('');
    expect(formatPairingInput('7KQ4X9PDEXTRA')).toBe('MENYO-7KQ4-X9PD');
  });
  it('knows when a code is complete', () => {
    expect(isCompletePairingCode('MENYO-7KQ4-X9PD')).toBe(true);
    expect(isCompletePairingCode('MENYO-7KQ4-X9P')).toBe(false);
  });
});

describe('changeCount', () => {
  it('counts each touched item once', () => {
    expect(
      changeCount({
        newSections: ['Grill'],
        added: [{ name: 'Kofta', section: 'Grill', priceEgp: 200 }],
        linked: [{ name: 'Mixed grill', section: 'Grill' }],
        priceChanged: [{ name: 'Mixed grill', from: 300, to: 420 }],
        renamed: [],
        availability: [{ name: 'Mixed grill', available: false }],
        retired: [{ name: 'Old' }],
        unchanged: 4,
        total: 6,
      }),
    ).toBe(3);
  });
});

describe('linkState', () => {
  it('reports the state a merchant should see', () => {
    expect(linkState(null)).toBe('none');
    expect(linkState({ status: 'active', orders_enabled: true, menu_sharing_enabled: true })).toBe('live');
    expect(linkState({ status: 'paused', orders_enabled: true, menu_sharing_enabled: true })).toBe('paused');
    expect(linkState({ status: 'active', orders_enabled: true, menu_sharing_enabled: false })).toBe('menu_off');
    expect(linkState({ status: 'revoked', orders_enabled: true, menu_sharing_enabled: true })).toBe('revoked');
  });
});

describe('menyoErrorMessage', () => {
  it('uses the function message when present, else the fallback', () => {
    expect(menyoErrorMessage({ error: { message: 'That code is invalid' } }, 'x')).toBe('That code is invalid');
    expect(menyoErrorMessage(null, 'Something went wrong')).toBe('Something went wrong');
  });
});
