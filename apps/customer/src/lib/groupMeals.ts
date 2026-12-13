import { ALLERGY_KEYS, type AllergyKey, type CartItem, type MenuItem } from '../data/types';
import {
  choiceForOption, customizationAllergyConflicts, editableLineNote, kitchenLineNote,
  lineAllergens, removedIngredients, validModifierCount,
} from './itemCustomization';

type Translate = (key: string) => string;

// Only dish-level information is shared. The snapshot detects changes between
// menus. It is not proof of price or permission to place an order.
export interface MealRequest {
  item: string;
  quantity: number;
  extras: [string, number][];
  recipe: string;
  note: string;
  alerts: AllergyKey[];
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('INVALID_SELECTION');
}

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const count = (value: number) => Number.isSafeInteger(value) && value >= 1 && value <= 99;
const validNote = (value: string) => typeof value === 'string' && !value.includes('\0') && Array.from(value).length <= 500;
const validAlerts = (values: AllergyKey[]) => Array.isArray(values) && values.length <= ALLERGY_KEYS.length &&
  new Set(values).size === values.length && Array.from(values).every(key => ALLERGY_KEYS.includes(key));

function dishFor(menu: MenuItem[], restaurant: string, id: string) {
  check(Array.isArray(menu) && text(restaurant) && text(id));
  const matches = menu.filter(d => d?.restaurantId === restaurant && d.id === id);
  const dish = matches[0];
  check(matches.length === 1 && dish.isAvailable === true && !dish.requiresPrescription &&
    text(dish.name) && Number.isSafeInteger(dish.priceEgp) && dish.priceEgp >= 0 &&
    Array.isArray(dish.modifiers) && Array.isArray(dish.flags));
  return dish;
}

/** Check the host's combined warnings using current menu declarations, including selected extras. */
export function groupConflicts(lines: CartItem[], menu: MenuItem[], alerts: AllergyKey[]): boolean {
  // A profile and the host basket may independently include the same alert.
  const warnings = [...new Set(alerts)];
  if (!validAlerts(warnings)) return true;
  return lines.some(line => {
    const dish = menu.find(d => d.id === line.itemId && d.restaurantId === line.restaurantId);
    return !dish?.isAvailable || !!dish.requiresPrescription ||
      customizationAllergyConflicts(dish, line.modifierChoices, warnings).length > 0;
  });
}

type Selection = Omit<MealRequest, 'recipe'>;

/** Use the same rules before sending and on receipt. No price, choice label,
 * generated kitchen prefix or allergy acknowledgement is trusted from a sender. */
function resolve(dish: MenuItem, selection: Selection) {
  const { extras, quantity, note, alerts } = selection;
  check(count(quantity) && validNote(note) && validAlerts(alerts) && Array.isArray(extras));
  const groups = new Set<string>();
  const options = new Map<string, MenuItem['modifiers'][number]>();
  for (const group of dish.modifiers) {
    check(text(group?.id) && !groups.has(group.id) && Array.isArray(group.options));
    groups.add(group.id);
    for (const option of group.options) {
      check(text(option?.id) && !options.has(option.id));
      options.set(option.id, group);
    }
  }
  check(extras.length <= options.size);
  const seen = new Set<string>();
  const flags: string[][] = [];
  const choices = Array.from(extras, pair => {
    check(Array.isArray(pair) && pair.length === 2);
    const [id, units] = pair;
    const group = options.get(id);
    const option = group?.options.find(o => o.id === id);
    check(group && option && !seen.has(id) && count(units) && option.isAvailable !== false &&
      text(group.name) && text(option.name) && Number.isSafeInteger(option.priceDeltaEgp));
    seen.add(id);
    const choice = choiceForOption(group, option, units);
    check((choice.quantity ?? 1) === units && Number.isSafeInteger(choice.priceDeltaEgp));
    flags.push([...(option.addsFlags ?? [])].sort());
    return choice;
  });
  for (const group of dish.modifiers) {
    check(validModifierCount(group, choices.filter(c => c.modifierId === group.id).length));
  }
  const total = quantity * choices.reduce((sum, c) => sum + c.priceDeltaEgp, dish.priceEgp);
  check(Number.isSafeInteger(total) && total >= 0 && total <= 2_147_483_647);
  check(customizationAllergyConflicts(dish, choices, alerts).length === 0);
  const removed = removedIngredients(dish.modifiers, choices);
  // Bind each add-on separately. Equal totals can mask an exchanged option,
  // a price increase offset by a discount, or a lost free extra.
  const recipe = JSON.stringify([
    dish.restaurantId, dish.id, dish.name, dish.priceEgp, quantity, [...dish.flags].sort(),
    choices.map((c, i) => [c.modifierId, c.modifierName, c.optionId, c.optionName, c.quantity ?? 1, c.priceDeltaEgp, flags[i]]),
    removed, alerts, note,
  ]);
  return { choices, removed, recipe, total };
}

// PostgreSQL prints one space after each jsonb structural comma and colon.
// Account for those spaces and UTF-8 labels in the per-participant 32 KiB cap.
function checkSize(requests: MealRequest[]) {
  const spaces = requests.reduce((n, r) => n + 11 + Math.max(0, r.extras.length * 2 - 1) +
    Math.max(0, r.alerts.length - 1), requests.length - 1);
  check(new TextEncoder().encode(JSON.stringify(requests)).length + spaces <= 32768);
}

export function mealRequests(lines: CartItem[], menu: MenuItem[], translations: Translate[]): MealRequest[] {
  check(Array.isArray(lines) && lines.length >= 1 && lines.length <= 12);
  const restaurant = lines[0]?.restaurantId;
  const requests = Array.from(lines, line => {
    check(line && line.restaurantId === restaurant && Array.isArray(line.modifierChoices) &&
      (line.notes === undefined || validNote(line.notes)) && (line.allergens === undefined || validAlerts(line.allergens)));
    const dish = dishFor(menu, restaurant, line.itemId);
    check(line.name === dish.name && line.basePriceEgp === dish.priceEgp);
    const extras = Array.from(line.modifierChoices, (c): [string, number] => {
      check(c && (c.quantity === undefined || count(c.quantity)));
      return [c.optionId, c.quantity ?? 1];
    });
    const selection: Selection = {
      item: line.itemId, quantity: line.quantity, extras,
      alerts: [...lineAllergens(line, translations)],
      note: editableLineNote(line, dish.modifiers, translations),
    };
    const { choices, removed, recipe, total } = resolve(dish, selection);
    // Check the structured briefing originally shown by this client. A newly
    // included ingredient or a lost allergy must not change it without review.
    if (line.customerNote !== undefined && line.notes && line.notes !== line.customerNote) {
      check(translations.some(t => line.notes === kitchenLineNote(removed, selection.alerts, selection.note, t)));
    }
    check(line.lineTotalEgp === undefined || line.lineTotalEgp === total);
    choices.forEach((current, index) => {
      const prior = line.modifierChoices[index];
      check(prior.modifierId === current.modifierId && prior.modifierName === current.modifierName &&
        prior.optionName === current.optionName && prior.priceDeltaEgp === current.priceDeltaEgp &&
        (prior.catalogOptionName ?? prior.optionName) === (current.catalogOptionName ?? current.optionName) &&
        (prior.unitPriceDeltaEgp === undefined || prior.unitPriceDeltaEgp === (current.unitPriceDeltaEgp ?? current.priceDeltaEgp)));
    });
    return { ...selection, recipe };
  });
  checkSize(requests);
  return requests;
}

/** Rebuild every line from the recipient's visibility-scoped menu or reject
 * the entire request. Never silently clamp, discard or substitute an option. */
export function rebuildMeals(requests: MealRequest[], menu: MenuItem[], restaurant: string, t: Translate): CartItem[] {
  check(Array.isArray(requests) && requests.length >= 1 && requests.length <= 12);
  const lines = Array.from(requests, (request, i) => {
    check(request && typeof request === 'object' && Object.keys(request).length === 6 &&
      ['item', 'quantity', 'extras', 'recipe', 'note', 'alerts'].every(key => Object.prototype.hasOwnProperty.call(request, key)));
    const dish = dishFor(menu, restaurant, request.item);
    const { choices, removed, recipe } = resolve(dish, request);
    check(recipe === request.recipe);
    const { alerts, note, quantity } = request;
    const notes = kitchenLineNote(removed, alerts, note, t);
    check(notes === undefined || validNote(notes));
    return {
      lineId: String(i), itemId: dish.id, name: dish.name, image: dish.image, restaurantId: restaurant,
      quantity, basePriceEgp: dish.priceEgp, modifierChoices: choices,
      notes, customerNote: note, allergens: [...alerts],
    };
  });
  checkSize(requests);
  return lines;
}

export function inviteCode(raw: string) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toLowerCase();
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(code) ? code : null;
}
