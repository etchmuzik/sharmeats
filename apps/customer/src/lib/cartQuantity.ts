import type { CartItem } from '../data/types';

// upsert_my_cart accepts 1–99 units per line, including merged additions.
export const MAX_LINE_QUANTITY = 99;

export function validLineQuantity(quantity: number): boolean {
  return Number.isInteger(quantity) && quantity >= 1 && quantity <= MAX_LINE_QUANTITY;
}

export function basketQuantitiesValid(lines: readonly CartItem[]): boolean {
  return lines.every(line => validLineQuantity(line.quantity));
}

type Addition = Pick<CartItem, 'restaurantId' | 'itemId' | 'name' | 'basePriceEgp' |
  'quantity' | 'modifierChoices' | 'notes' | 'allergens'>;

/** The item screen and the atomic store mutation must target the same line. */
export function mergeIndex(lines: readonly CartItem[], item: Addition): number {
  if (item.notes) return -1;
  const allergens = [...(item.allergens ?? [])].sort();
  return lines.findIndex(line =>
    line.restaurantId === item.restaurantId && line.itemId === item.itemId &&
    line.name === item.name && line.basePriceEgp === item.basePriceEgp && !line.notes &&
    line.modifierChoices.length === item.modifierChoices.length &&
    line.modifierChoices.every(c => item.modifierChoices.some(choice =>
      choice.optionId === c.optionId && (choice.quantity ?? 1) === (c.quantity ?? 1) &&
      choice.priceDeltaEgp === c.priceDeltaEgp &&
      choice.optionName === c.optionName && choice.modifierName === c.modifierName,
    )) &&
    (line.allergens ?? []).length === allergens.length &&
    [...(line.allergens ?? [])].sort().every((key, index) => key === allergens[index]));
}

export function wouldExceedLineQuantity(lines: readonly CartItem[], item: Addition): boolean {
  const quantity = lines[mergeIndex(lines, item)]?.quantity ?? 0;
  return !validLineQuantity(item.quantity) || !validLineQuantity(quantity + item.quantity);
}
