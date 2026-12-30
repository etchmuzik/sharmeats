/**
 * Reorder revalidation.
 *
 * One-tap reorder loads a PAST order's lines straight into the cart, carrying
 * that order's prices and modifier deltas with them. Menus change: an item can
 * be repriced, sold out, or removed entirely between orders. Before this
 * module, the customer saw the old price all the way to checkout and only found
 * out at the final tap, because `place_order` recomputes every price from
 * `menu_items` and raises ITEM_UNAVAILABLE (verified against the deployed body).
 *
 * The money was never at risk — the server is authoritative and would never
 * have charged the stale price. What was at risk is the customer's trust on the
 * single highest-intent action in the app: a confident "Reorder" that ends in a
 * rejection reads as the app being broken.
 *
 * So this reconciles the saved lines against the CURRENT menu before the cart
 * is populated, and reports exactly what changed so the UI can say so plainly.
 * It deliberately does not decide policy — the caller chooses whether to drop
 * lines, ask, or proceed.
 */
import type { CartItem, MenuItem } from '../data/types';
import { isItemOrderable } from './menuStockRefresh';
import { choiceForOption, validModifierCount } from './itemCustomization';

export type LineChangeKind = 'removed' | 'unavailable' | 'price_up' | 'price_down' | 'modifier_gone' | 'selection_changed' | 'quantity_changed';

export interface LineChange {
  kind: LineChangeKind;
  itemId: string;
  name: string;
  /** Price the past order paid, per unit including modifiers. */
  oldPriceEgp?: number;
  /** Price now, per unit including the still-valid modifiers. */
  newPriceEgp?: number;
  details?: string;
  previousLabel?: string;
  previousQuantity?: number;
  currentQuantity?: number;
}

export interface ReorderCheck {
  /** Lines that can go in the cart, repriced to today's menu. */
  lines: CartItem[];
  /** Everything that differs from the past order. Empty = clean reorder. */
  changes: LineChange[];
  /** True when nothing orderable survived — the caller should not open a cart. */
  allGone: boolean;
}

/** Compare each line to its own snapshot. If two changes cancel each other
 * out, show the changed components even though the meal total is unchanged. */
export function lineMenuChanges(before: CartItem, name: string, base: number, choices: CartItem['modifierChoices']): LineChange[] {
  const priceChange = (label: string, previous: number, current: number): LineChange => ({
    kind: current > previous ? 'price_up' : 'price_down', itemId: before.itemId, name: label,
    oldPriceEgp: previous, newPriceEgp: current,
  });
  const oldUnit = before.modifierChoices.reduce((sum, c) => sum + c.priceDeltaEgp, before.basePriceEgp);
  const newUnit = choices.reduce((sum, c) => sum + c.priceDeltaEgp, base);
  const selectionChanges: LineChange[] = [];
  if (before.name && before.name !== name) {
    selectionChanges.push({ kind: 'selection_changed', itemId: before.itemId, name, previousLabel: before.name });
  }
  for (const choice of choices) {
    const previous = before.modifierChoices.find(c => c.optionId === choice.optionId);
    if (!previous) continue;
    const oldName = previous.catalogOptionName ?? previous.optionName;
    const currentName = choice.catalogOptionName ?? choice.optionName;
    if (oldName && (oldName !== currentName || previous.modifierName !== choice.modifierName)) {
      selectionChanges.push({ kind: 'selection_changed', itemId: before.itemId,
        name: `${choice.modifierName} · ${currentName}`, previousLabel: `${previous.modifierName} · ${oldName}` });
    }
    if ((previous.quantity ?? 1) !== (choice.quantity ?? 1)) {
      selectionChanges.push({ kind: 'quantity_changed', itemId: before.itemId, name: currentName,
        previousQuantity: previous.quantity ?? 1, currentQuantity: choice.quantity ?? 1 });
    }
  }
  if (oldUnit !== newUnit) return [...selectionChanges, priceChange(name, oldUnit, newUnit)];

  const changes = before.basePriceEgp === base ? [] : [priceChange(name, before.basePriceEgp, base)];
  for (const choice of choices) {
    const previous = before.modifierChoices.find(c => c.optionId === choice.optionId);
    if (previous && previous.priceDeltaEgp !== choice.priceDeltaEgp) {
      changes.push(priceChange(`${name} · ${choice.optionName}`, previous.priceDeltaEgp, choice.priceDeltaEgp));
    }
  }
  return [...selectionChanges, ...changes];
}

/**
 * Reconcile past-order lines against the current menu.
 *
 * Rules, in the order they are applied per line:
 *   - item no longer on the menu        -> dropped, reported 'removed'
 *   - sold out or prescription only      -> dropped, reported 'unavailable'
 *   - a chosen modifier option is gone  -> line KEPT without that option and
 *                                          reported 'modifier_gone', because
 *                                          dropping a whole dish over one
 *                                          missing extra is worse than telling
 *                                          the customer the extra is gone
 *   - price differs                     -> line kept at TODAY's price, reported
 *                                          'price_up' or 'price_down'
 *
 * `quantity`, `notes` and `allergens` always carry over untouched: they are the
 * customer's own input, not menu data.
 */
export function checkReorder(pastLines: CartItem[], currentMenu: MenuItem[]): ReorderCheck {
  const byId = new Map(currentMenu.map((m) => [m.id, m]));
  const lines: CartItem[] = [];
  const changes: LineChange[] = [];

  for (const line of pastLines) {
    const current = byId.get(line.itemId);

    if (!current) {
      changes.push({ kind: 'removed', itemId: line.itemId, name: line.name });
      continue;
    }
    if (!isItemOrderable(current)) {
      changes.push({ kind: 'unavailable', itemId: line.itemId, name: current.name });
      continue;
    }

    // Keep only modifier choices that still exist on the current item, and
    // reprice each from the live option rather than trusting the saved delta.
    const liveOptions = new Map(
      current.modifiers.flatMap((m) => m.options.map((o) => [o.id, { option: o, modifier: m }])),
    );
    const keptChoices: CartItem['modifierChoices'] = [];
    const lostOptions: string[] = [];
    for (const choice of line.modifierChoices) {
      const live = liveOptions.get(choice.optionId);
      if (!live || live.option.isAvailable === false) {
        lostOptions.push(choice.optionName);
        continue;
      }
      keptChoices.push(choiceForOption(live.modifier, live.option, choice.quantity));
    }
    const invalidSelection = current.modifiers.some(group =>
      !validModifierCount(group, keptChoices.filter(choice => choice.modifierId === group.id).length),
    );
    if (lostOptions.length || invalidSelection) {
      changes.push({ kind: 'modifier_gone', itemId: line.itemId, name: current.name, details: lostOptions.join(', ') });
    }

    if (invalidSelection) continue;

    changes.push(...lineMenuChanges(line, current.name, current.priceEgp, keptChoices));

    lines.push({
      ...line,
      // Refresh the display fields from the live item too, so a renamed dish or
      // a new photo does not show the customer last month's version.
      name: current.name,
      image: current.image,
      basePriceEgp: current.priceEgp,
      modifierChoices: keptChoices,
    });
  }

  return { lines, changes, allGone: lines.length === 0 && pastLines.length > 0 };
}

/**
 * Human-readable summary of the changes, given a translator and money
 * formatter. Kept here (rather than in a screen) because both the Orders tab
 * "Order again" and the Home "Saved for you" presets need the identical
 * wording — two copies would drift.
 */
export function describeReorderChanges(
  changes: LineChange[],
  t: (key: string, vars?: Record<string, string | number>) => string,
  formatMoney: (egp: number) => string,
): string {
  return changes
    .map((c) => {
      switch (c.kind) {
        case 'quantity_changed':
          return t('orders.reorderQuantityChanged', { name: c.name, previous: c.previousQuantity ?? 1, current: c.currentQuantity ?? 1 });
        case 'selection_changed':
          return t('orders.reorderSelectionChanged', { previous: c.previousLabel ?? '', name: c.name });
        case 'price_up':
        case 'price_down':
          return t('orders.reorderPriceChanged', {
            name: c.name,
            price: formatMoney(c.newPriceEgp ?? 0),
            previous: formatMoney(c.oldPriceEgp ?? 0),
          });
        case 'unavailable':
          return t('orders.reorderUnavailable', { name: c.name });
        case 'removed':
          return t('orders.reorderRemoved', { name: c.name });
        case 'modifier_gone':
          return [t('orders.reorderModifierGone', { name: c.name }), c.details].filter(Boolean).join(' · ');
      }
    })
    .join('\n');
}
