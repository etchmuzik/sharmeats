import { expect, it } from 'vitest';
import { checkoutAllergens, choiceForOption, customizationAllergyConflicts, editableLineNote, kitchenLineNote, lineAllergens, removedIngredients, validModifierCount } from './itemCustomization';
import type { CartItem, MenuItem, Modifier } from '../data/types';
import ar from '../i18n/locales/ar.json';
import en from '../i18n/locales/en.json';

const tEn = (key: string) => en[key as keyof typeof en];
const tAr = (key: string) => ar[key as keyof typeof ar];
const group: Modifier = { id: 'veg', name: 'Ingredients', style: 'ingredients', required: false, minSelect: 0,
  maxSelect: 2, options: [{ id: 'onion', name: 'Onion', isDefault: true, priceDeltaEgp: 0 }] };
const line: CartItem = { lineId: 'l', itemId: 'i', name: 'Burger', basePriceEgp: 95, quantity: 2,
  restaurantId: 'r', image: '', modifierChoices: [], allergens: ['eggs'], notes: 'No: Onion\n⚠ Avoid: Eggs\nSauce on the side' };

it('can restore an ingredient and clear an allergy while editing a legacy line without repeating its kitchen instructions', () => {
  const freeText = editableLineNote(line, [group], [tEn, tAr]);
  expect(freeText).toBe('Sauce on the side');
  const chosen = [{ modifierId: 'veg', modifierName: 'Ingredients', optionId: 'onion', optionName: 'Onion', priceDeltaEgp: 0 }];
  expect(kitchenLineNote(removedIngredients([group], chosen), [], freeText, tAr)).toBe('Sauce on the side');
  const translated = kitchenLineNote(['Onion'], ['eggs'], freeText, tAr);
  expect(editableLineNote({ ...line, notes: translated }, [group], [tEn, tAr])).toBe(freeText);
});

it('preserves literal free text that resembles a generated note', () => {
  expect(editableLineNote({ ...line, customerNote: 'No: Onion' }, [group], [tEn])).toBe('No: Onion');
  expect(editableLineNote({ ...line, notes: 'No: Tomatoes\nPlease call' }, [group], [tEn])).toBe('No: Tomatoes\nPlease call');
});

it('matches the placement rules for optional groups and legacy required groups', () => {
  expect(validModifierCount({ ...group, required: true, minSelect: 0 }, 0)).toBe(false);
  const two = { ...group, minSelect: 2 };
  expect([0, 1, 2, 3].map(n => validModifierCount(two, n))).toEqual([true, false, true, false]);
});

it('restores known English and Arabic allergy markers without reading allergies into free text', () => {
  const labels = [tEn, tAr];
  const snapshot = { ...line, allergens: undefined };
  expect(lineAllergens(snapshot, labels)).toEqual(['eggs']);
  expect(editableLineNote(snapshot, [group], labels)).toBe('Sauce on the side');
  expect(lineAllergens({ ...snapshot, notes: kitchenLineNote(['Onion'], ['soy', 'dairy'], 'extra hot', tAr) }, labels)).toEqual(['soy', 'dairy']);
  expect(lineAllergens({ ...snapshot, notes: 'Avoid eggs if possible' }, labels)).toEqual([]);
});

it('warns about a restaurant-declared allergen in a selected extra and clears it when removed', () => {
  const extra: Modifier = { ...group, style: 'addons', options: [
    { id: 'pesto', name: 'Pesto', priceDeltaEgp: 10, maxQuantity: 3, addsFlags: ['contains_nuts'] },
  ] };
  const meal: MenuItem = { id: 'i', restaurantId: 'r', sectionId: 'sec', name: 'Pizza', description: '',
    priceEgp: 100, image: '', isAvailable: true, flags: ['spicy'], modifiers: [extra] };
  expect(customizationAllergyConflicts(meal, [choiceForOption(extra, extra.options[0], 2)], ['nuts', 'spicy']))
    .toEqual(['nuts', 'spicy']);
  expect(customizationAllergyConflicts(meal, [], ['nuts', 'spicy'])).toEqual(['spicy']);
});

it('preserves retained dish alerts when order-wide alerts are changed and deduplicates the kitchen summary', () => {
  const remaining = { ...line, allergens: undefined, notes: kitchenLineNote([], ['eggs'], '', tAr) };
  expect(checkoutAllergens([remaining], ['sesame', 'eggs'], [tEn, tAr])).toEqual(['sesame', 'eggs']);
  expect(checkoutAllergens([remaining], [], [tEn, tAr])).toEqual(['eggs']);
});
