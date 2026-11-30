import { describe, expect, it } from 'vitest';
import type { CartItem } from '../data/types';
import type { PreparedReorder } from './prepareCart';
import { decideReorder, reorderConsent } from './reorderConsent';

const meal: CartItem = { itemId: 'dish', lineId: 'line', restaurantId: 'cafe', name: 'Pizza', basePriceEgp: 100,
  quantity: 1, image: '', modifierChoices: [{ modifierId: 'extras', modifierName: 'Extras', optionId: 'cheese',
    optionName: 'Cheese', quantity: 2, priceDeltaEgp: 50 }] };
const exact: PreparedReorder = { lines: [meal], changes: [], allGone: false, source: 'server' };
const empty = { hydrated: true, checkoutKey: null, restaurantId: null, lines: [] };
const occupied = { ...empty, lines: [{ ...meal, notes: 'No onion' }], restaurantId: 'cafe' };

describe('repeat-order consent for saved meals and order history', () => {
  it('keeps one-tap exact orders for an empty cart and asks about a cart even at the same restaurant', () => {
    expect(decideReorder(empty, exact)).toBe('apply');
    expect(decideReorder(occupied, exact)).toBe('confirm');
    expect(decideReorder({ ...occupied, restaurantId: 'different' }, exact)).toBe('confirm');
    expect(decideReorder(occupied, exact, reorderConsent(occupied, exact))).toBe('apply');
  });
  it('requires fresh consent when a cart or a paid extra changes during review', () => {
    const approved = reorderConsent(occupied, exact);
    expect(decideReorder({ ...occupied, lines: [...occupied.lines] }, exact, approved)).toBe('confirm');
    expect(decideReorder({ ...occupied, kitchenNotes: 'Use separate bags' }, exact, approved)).toBe('confirm');
    expect(decideReorder({ ...occupied, aggregateAllergens: ['sesame'] }, exact, approved)).toBe('confirm');
    expect(decideReorder({ ...occupied, allergyReviewRequired: true }, exact, approved)).toBe('confirm');
    const cheaper = { ...exact, lines: [{ ...meal, basePriceEgp: 90 }] };
    expect(decideReorder(occupied, cheaper, approved)).toBe('confirm');
    const fewer = { ...exact, lines: [{ ...meal, modifierChoices: [{ ...meal.modifierChoices[0], quantity: 1 }] }] };
    expect(decideReorder(occupied, fewer, approved)).toBe('confirm');
    expect(decideReorder(occupied, { ...exact, lines: [{ ...meal, image: 'new-cache-url' }] }, approved)).toBe('apply');
  });
  it('keeps a pending or hydrating checkout intact even after the customer agreed to replace the cart', () => {
    const approved = reorderConsent(occupied, exact);
    expect(decideReorder({ ...occupied, checkoutKey: 'pending' }, exact, approved)).toBe('recover');
    expect(decideReorder({ ...empty, hydrated: false }, exact, approved)).toBe('loading');
  });
  it('requires menu changes to be confirmed and does not load an empty result', () => {
    const changed: PreparedReorder = { ...exact, changes: [{ kind: 'unavailable', name: 'Soup', itemId: 'soup' }] };
    expect(decideReorder(empty, changed)).toBe('confirm');
    expect(decideReorder(empty, changed, reorderConsent(empty, changed))).toBe('apply');
    expect(decideReorder(occupied, { ...exact, lines: [], allGone: true })).toBe('unavailable');
  });
});
