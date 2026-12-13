import { describe, expect, it } from 'vitest';
import type { CartItem, MenuItem, Modifier } from '../data/types';
import ar from '../i18n/locales/ar.json';
import en from '../i18n/locales/en.json';
import { groupConflicts, inviteCode, mealRequests, rebuildMeals, type MealRequest } from './groupMeals';
import { choiceForOption, kitchenLineNote } from './itemCustomization';

const english = (key: string) => en[key as keyof typeof en];
const arabic = (key: string) => ar[key as keyof typeof ar];
const translations = [arabic, english];
const size: Modifier = {
  id: 'size', name: 'Size', style: 'size', required: true, minSelect: 1, maxSelect: 1,
  options: [{ id: 'large', name: 'Large', priceDeltaEgp: 10 }, { id: 'regular', name: 'Regular', priceDeltaEgp: 0 }],
};
const extras: Modifier = {
  id: 'extras', name: 'Extras', style: 'addons', required: false, minSelect: 0, maxSelect: 3,
  options: [
    { id: 'cheese', name: 'Cheese', priceDeltaEgp: 5, maxQuantity: 4 },
    { id: 'pickle', name: 'Pickle', priceDeltaEgp: 0, maxQuantity: 3 },
    { id: 'pesto', name: 'Pesto', priceDeltaEgp: 3, addsFlags: ['contains_nuts'] },
  ],
};
const ingredients: Modifier = {
  id: 'ingredients', name: 'Ingredients', style: 'ingredients', required: false, minSelect: 0, maxSelect: 1,
  options: [{ id: 'onion', name: 'Onion', priceDeltaEgp: 0, isDefault: true }],
};
const menu: MenuItem[] = [{
  id: 'burger', restaurantId: 'kitchen', sectionId: 'main', name: 'Burger', description: '', priceEgp: 90,
  image: 'current.png', isAvailable: true, flags: [], modifiers: [size, extras, ingredients],
}];
const line: CartItem = {
  lineId: 'private-id', itemId: 'burger', restaurantId: 'kitchen', name: 'Burger', image: 'private-image.png',
  quantity: 2, basePriceEgp: 90, customerNote: 'Sauce on the side', allergens: ['eggs'],
  notes: kitchenLineNote(['Onion'], ['eggs'], 'Sauce on the side', english),
  modifierChoices: [
    choiceForOption(size, size.options[0]), choiceForOption(extras, extras.options[0], 3),
    choiceForOption(extras, extras.options[1], 2),
  ],
};

const send = (lines: CartItem[] = [line], dishes = menu) => mealRequests(lines, dishes, translations);
const receive = (requests: MealRequest[], dishes = menu) => rebuildMeals(requests, dishes, 'kitchen', arabic);

describe('group meal exchange', () => {
  it('shares only the requested dishes and keeps repeated add-ons per meal, even for identical dishes', () => {
    const requests = send([line, { ...line, quantity: 1 }]);
    expect(requests[0].extras).toEqual([['large', 1], ['cheese', 3], ['pickle', 2]]);
    expect(Object.keys(requests[0]).sort()).toEqual(['alerts', 'extras', 'item', 'note', 'quantity', 'recipe']);
    expect(JSON.stringify(requests)).not.toContain('private-');
    const result = receive(JSON.parse(JSON.stringify(requests)));
    expect(result.map(r => r.quantity)).toEqual([2, 1]);
    expect(result[0].lineId).not.toBe(result[1].lineId);
    expect(result[0]).toMatchObject({
      basePriceEgp: 90, customerNote: line.customerNote, image: 'current.png', allergens: ['eggs'],
      notes: kitchenLineNote(['Onion'], ['eggs'], 'Sauce on the side', arabic),
    });
    expect(result[0].modifierChoices).toEqual(line.modifierChoices);
    expect(result[0].modifierChoices[1].priceDeltaEgp).toBe(15);
    expect(result[0].allergens).not.toBe(requests[0].alerts);
    expect(requests[0].alerts).not.toBe(line.allergens);
  });

  it('restores legacy localized warnings and removals once and preserves customer-authored instructions', () => {
    const request = send([{ ...line, customerNote: undefined, allergens: undefined }]);
    expect(request[0]).toMatchObject({ alerts: ['eggs'], note: 'Sauce on the side' });
    const translated = receive(request);
    expect(send(translated)).toEqual(request);
    expect(translated[0].notes).toBe('بدون: Onion\n⚠ بدون: بيض\nSauce on the side');
  });

  it('checks allergy flags only for the dish and selected options, using host alerts separately', () => {
    const pesto = { ...line, modifierChoices: [...line.modifierChoices, choiceForOption(extras, extras.options[2])] };
    expect(groupConflicts([line], menu, ['nuts'])).toBe(false);
    expect(groupConflicts([line], menu, ['nuts', 'nuts'])).toBe(false);
    expect(groupConflicts(receive(send([pesto])), menu, ['nuts'])).toBe(true);
    expect(groupConflicts([line], [{ ...menu[0], flags: ['spicy'] }], ['spicy'])).toBe(true);
    expect(groupConflicts([line], [], ['nuts'])).toBe(true);
    expect(() => send([{ ...pesto, allergens: ['nuts'] }])).toThrow('INVALID_SELECTION');
  });

  it('rejects changes to individual prices even when the overall meal price stays constant', () => {
    const changed = structuredClone(menu);
    changed[0].priceEgp -= 3;
    changed[0].modifiers[1].options[0].priceDeltaEgp += 1;
    expect(() => receive(send(), changed)).toThrow('INVALID_SELECTION');
    expect(() => send([line], changed)).toThrow('INVALID_SELECTION');
  });

  it('rejects the full set if a single request changes, including a free add-on count', () => {
    const requests = send([line, line]);
    requests[1].extras[2][1] = 1;
    expect(() => receive(requests)).toThrow('INVALID_SELECTION');
  });

  const changes: ((dish: MenuItem) => void)[] = [
    dish => { dish.restaurantId = 'other'; },
    dish => { dish.name = 'Different'; },
    dish => { dish.isAvailable = false; },
    dish => { dish.requiresPrescription = true; },
    dish => { dish.priceEgp = -1; },
    dish => { dish.priceEgp = NaN; },
    dish => { dish.modifiers[1].options[0].isAvailable = false; },
    dish => { dish.modifiers[1].options[0].maxQuantity = 2; },
    dish => { dish.modifiers[1].options[0].priceDeltaEgp = Infinity; },
    dish => { dish.modifiers[1].options[0].name = 'Other'; },
    dish => { dish.modifiers[1].maxSelect = 1; },
    dish => { dish.modifiers[1].options[1].id = 'cheese'; },
    dish => { dish.modifiers[0].id = 'moved'; },
    dish => { dish.modifiers[2].required = true; },
  ];
  it.each(changes)('validates stock, catalog, prices and cardinality on both sides, case %#', change => {
    const changed = structuredClone(menu);
    change(changed[0]);
    expect(() => receive(send(), changed)).toThrow('INVALID_SELECTION');
    expect(() => send([line], changed)).toThrow('INVALID_SELECTION');
  });

  it('requires a fresh review if a warning or removed ingredient changes before collection', () => {
    const changed = structuredClone(menu);
    changed[0].modifiers[2].options[0].name = 'Chili';
    expect(() => receive(send(), changed)).toThrow('INVALID_SELECTION');
    expect(() => send([line], changed)).toThrow('INVALID_SELECTION');
    expect(() => send([{ ...line, allergens: [] }])).toThrow('INVALID_SELECTION');
    const flagged = structuredClone(menu);
    flagged[0].modifiers[1].options[0].addsFlags = ['contains_nuts'];
    expect(() => receive(send(), flagged)).toThrow('INVALID_SELECTION');
  });

  it('rejects mixed restaurants, stale clipped totals and malformed senders', () => {
    const other = { ...line, restaurantId: 'second' };
    expect(() => send([line, other], [...menu, { ...menu[0], restaurantId: 'second' }])).toThrow('INVALID_SELECTION');
    for (const invalid of [
      null, { ...line, quantity: 0 }, { ...line, modifierChoices: [null] }, { ...line, modifierChoices: [] },
      { ...line, lineTotalEgp: 10 }, { ...line, allergens: ['unknown'] }, { ...line, notes: 123 },
    ]) expect(() => send([invalid as CartItem])).toThrow('INVALID_SELECTION');
  });

  it('rejects malformed requests, unexpected fields and mismatched snapshots before returning any cart', () => {
    const [r] = send();
    for (const invalid of [
      ...[0, 1.1, 100, NaN, '2', null, undefined, 3].map(quantity => ({ ...r, quantity })),
      ...[null, ['cheese'], [[null, 1]], [['cheese', '1']], [['cheese', 0]], [['cheese', 1.3]],
        [...r.extras, ['cheese', 1]], [['large', 1], ['regular', 1]], [['large', 1], ['missing', 1]]].map(extras => ({ ...r, extras })),
      null, 'burger', {}, { ...r, note: 5 }, { ...r, note: 'X'.repeat(501) }, { ...r, alerts: ['unknown'] },
      { ...r, alerts: ['eggs', 'eggs'] }, { ...r, alerts: [] }, { ...r, recipe: '' }, { ...r, price: 1 },
    ]) expect(() => receive([invalid as MealRequest])).toThrow('INVALID_SELECTION');
  });

  it('enforces the SQL payload limit and the final kitchen note limit including localized prefixes', () => {
    expect(() => send([])).toThrow('INVALID_SELECTION');
    expect(() => send(Array(13).fill(line))).toThrow('INVALID_SELECTION');
    expect(() => send(Array(12).fill({ ...line, customerNote: '🥪'.repeat(480), notes: undefined }))).toThrow('INVALID_SELECTION');
    const request = send([{ ...line, notes: undefined, customerNote: 'x'.repeat(500) }]);
    expect(() => receive(request)).toThrow('INVALID_SELECTION');
  });

  it('normalizes just the invite UUID', () => {
    const raw = 'ABCD1234-ABCD-ABCD-ABCD-ABCDEF123456';
    expect(inviteCode(' ' + raw + '\n')).toBe(raw.toLowerCase());
    expect(inviteCode(raw + '?mode=send')).toBeNull();
    expect(inviteCode('')).toBeNull();
  });
});
