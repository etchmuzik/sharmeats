import { ALLERGY_KEYS, ALLERGY_TO_FLAG, type AllergyKey, type CartItem, type CartItemModifierChoice, type Modifier, type ModifierOption, type MenuItem } from '../data/types';

export function maxOptionQuantity(group: Modifier, option: ModifierOption): number {
  return group.style === 'addons' && option.priceDeltaEgp >= 0 && Number.isSafeInteger(option.maxQuantity)
    ? Math.max(1, option.maxQuantity ?? 1) : 1;
}

export function choiceForOption(group: Modifier, option: ModifierOption, requested = 1): CartItemModifierChoice {
  const quantity = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, maxOptionQuantity(group, option))) : 1;
  return {
    modifierId: group.id,
    modifierName: group.name,
    optionId: option.id,
    optionName: quantity > 1 ? `${quantity} × ${option.name}` : option.name,
    priceDeltaEgp: quantity * option.priceDeltaEgp,
    ...(quantity > 1 ? { quantity, unitPriceDeltaEgp: option.priceDeltaEgp, catalogOptionName: option.name } : {}),
  };
}

export function modifierQuantities(choices: CartItemModifierChoice[]): Record<string, number> | undefined {
  const repeated: Record<string, number> = {};
  for (const choice of choices) {
    if (choice.quantity !== undefined && choice.quantity > 1) repeated[choice.optionId] = choice.quantity;
  }
  return Object.keys(repeated).length ? repeated : undefined;
}

export function validModifierCount(group: Modifier, count: number): boolean {
  const minimum = group.required ? Math.max(1, group.minSelect) : count > 0 ? group.minSelect : 0;
  return count >= minimum && count <= group.maxSelect;
}

/** Only use dietary warnings explicitly supplied by the restaurant for this dish or its selected options. */
export function customizationAllergyConflicts(item: MenuItem, choices: CartItemModifierChoice[], allergies: AllergyKey[]): AllergyKey[] {
  const selected = new Set(choices.map(c => c.optionId));
  const flags = new Set(item.flags);
  for (const group of item.modifiers) {
    for (const option of group.options) {
      if (selected.has(option.id)) option.addsFlags?.forEach(flag => flags.add(flag));
    }
  }
  return allergies.filter(key => {
    const flag = ALLERGY_TO_FLAG[key];
    return flag !== undefined && flags.has(flag);
  });
}

export function removedIngredients(groups: Modifier[], chosen: CartItemModifierChoice[]): string[] {
  const ids = new Set(chosen.map(c => c.optionId));
  return groups.filter(g => g.style === 'ingredients')
    .flatMap(g => g.options.filter(o => o.isDefault && !ids.has(o.id)).map(o => o.name));
}

type Translate = (key: string) => string;

export function kitchenLineNote(removed: string[], allergens: AllergyKey[], text: string, t: Translate): string | undefined {
  const lines: string[] = [];
  if (removed.length) lines.push(`${t('modifier.no')}: ${removed.join(', ')}`);
  if (allergens.length) lines.push(`⚠ ${t('cart.allergensPrefix')}: ${allergens.map(a => t('allergy.' + a)).join(', ')}`);
  if (text.trim()) lines.push(text.trim());
  return lines.length ? lines.join('\n') : undefined;
}

/** Recover the old app's structured allergy briefing from a server snapshot.
 * Only recognize the complete localized marker and known labels. Never infer
 * allergies from arbitrary free text. */
export function lineAllergens(line: CartItem, translations: Translate[]): AllergyKey[] {
  if (line.allergens) return line.allergens;
  const noteLines = (line.notes ?? '').split('\n');
  for (const t of translations) {
    const firstIsRemoval = translations.some(tr => noteLines[0].startsWith(tr('modifier.no') + ': '));
    const warning = noteLines[firstIsRemoval ? 1 : 0];
    const prefix = `⚠ ${t('cart.allergensPrefix')}: `;
    if (!warning?.startsWith(prefix)) continue;
    const labels = warning.slice(prefix.length).split(', ');
    const keys = labels.map(label => ALLERGY_KEYS.find(key => t('allergy.' + key) === label));
    if (keys.every((key): key is AllergyKey => key !== undefined)) return keys;
  }
  return [];
}

/** Keep per-dish warnings when editing the separate instructions for the whole order. */
export function checkoutAllergens(lines: CartItem[], orderWide: AllergyKey[], translations: Translate[]): AllergyKey[] {
  const alerts = new Set(orderWide);
  for (const line of lines) {
    for (const key of lineAllergens(line, translations)) alerts.add(key);
  }
  return [...alerts];
}

/** Older and server-saved lines only have the complete kitchen note. Strip an
 * exact generated prefix, keeping every other line as customer-authored text. */
export function editableLineNote(line: CartItem, groups: Modifier[], translations: Translate[]): string {
  if (line.customerNote !== undefined) return line.customerNote;
  const lines = (line.notes ?? '').split('\n');
  const removed = removedIngredients(groups, line.modifierChoices);
  if (removed.length && translations.some(t => lines[0] === kitchenLineNote(removed, [], '', t))) lines.shift();
  const allergens = lineAllergens(line, translations);
  if (allergens.length && translations.some(t => lines[0] === kitchenLineNote([], allergens, '', t))) lines.shift();
  return lines.join('\n');
}
