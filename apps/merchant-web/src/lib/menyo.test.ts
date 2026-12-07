import { describe, expect, it } from 'vitest';
import { changeCount, formatPairingInput, isCompletePairingCode, linkState, menyoErrorCode, menyoErrorMessage } from './menyo';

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
        added: [{ key: 'item_kofta', name: 'Kofta', section: 'Grill', priceEgp: 200 }],
        linked: [{ key: 'item_mixed', name: 'Mixed grill', section: 'Grill' }],
        priceChanged: [{ key: 'item_mixed', name: 'Mixed grill', section: 'Grill', from: 300, to: 420 }],
        renamed: [],
        availability: [{ key: 'item_mixed', name: 'Mixed grill', section: 'Grill', available: false }],
        retired: [{ key: 'catalog:i9', name: 'Old' }],
        unchanged: 4,
        total: 6,
      }),
    ).toBe(3);
  });

  it('counts same-named dishes in different sections separately', () => {
    expect(
      changeCount({
        newSections: [],
        added: [],
        linked: [],
        priceChanged: [
          { key: 'item_pizza_l', name: 'Large pizza', section: 'Pizza', from: 180, to: 200 },
          { key: 'item_offer_l', name: 'Large pizza', section: 'Offers', from: 140, to: 150 },
        ],
        renamed: [],
        availability: [],
        retired: [{ key: 'catalog:i1', name: 'Large pizza' }],
        unchanged: 0,
        total: 2,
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

describe('menyoErrorCode', () => {
  it('reads the code from the function error envelope', () => {
    expect(menyoErrorCode({ ok: false, error: { code: 'MENU_CHANGED', message: 'x' } })).toBe('MENU_CHANGED');
    expect(menyoErrorCode(null)).toBeNull();
    expect(menyoErrorCode({ error: { code: 42 } })).toBeNull();
  });
});

describe('menyoErrorMessage', () => {
  it('uses the function message when present, else the fallback', () => {
    expect(menyoErrorMessage({ error: { message: 'That code is invalid' } }, 'x')).toBe('That code is invalid');
    expect(menyoErrorMessage(null, 'Something went wrong')).toBe('Something went wrong');
  });
});
