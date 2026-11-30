import type { AllergyKey, CartItem } from '../data/types';
import type { PreparedReorder } from './prepareCart';

type Basket = {
  restaurantId: string | null;
  lines: CartItem[];
  checkoutKey: string | null;
  hydrated: boolean;
  kitchenNotes?: string;
  aggregateAllergens?: readonly AllergyKey[];
  allergyReviewRequired?: boolean;
};

export interface ReorderConsent {
  basketLines: CartItem[];
  kitchenDraft: string;
  restaurantId: string | null;
  offer: string;
}

export function reorderConsent(cart: Basket, prepared: PreparedReorder): ReorderConsent {
  // Commercial terms and the exact recipe matter. A refreshed image URL does not.
  const recipes = prepared.lines.map(line => [
    line.itemId, line.name, line.quantity, line.basePriceEgp, line.notes, line.customerNote,
    line.allergens, line.modifierChoices.map(c => [c.modifierId, c.optionId, c.optionName, c.quantity ?? 1, c.priceDeltaEgp]),
  ]);
  return {
    basketLines: cart.lines,
    kitchenDraft: JSON.stringify([cart.kitchenNotes ?? '', cart.aggregateAllergens ?? [], !!cart.allergyReviewRequired]),
    restaurantId: cart.restaurantId,
    offer: JSON.stringify([recipes, prepared.changes]),
  };
}

export function decideReorder(cart: Basket, prepared: PreparedReorder, consent?: ReorderConsent) {
  if (!cart.hydrated) return 'loading';
  if (cart.checkoutKey) return 'recover';
  if (prepared.allGone || !prepared.lines.length) return 'unavailable';
  if (!consent && !cart.lines.length && !prepared.changes.length) return 'apply';
  const current = reorderConsent(cart, prepared);
  if (consent && current.basketLines === consent.basketLines && current.restaurantId === consent.restaurantId
    && current.kitchenDraft === consent.kitchenDraft && current.offer === consent.offer) return 'apply';
  return 'confirm';
}
