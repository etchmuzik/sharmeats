import { ALLERGY_KEYS, type AllergyKey, type CartItem, type CartItemModifierChoice, type Modifier } from '../data/types';

export function validModifierCount(group: Modifier, count: number): boolean {
  const minimum = group.required ? Math.max(1, group.minSelect) : count > 0 ? group.minSelect : 0;
  return count >= minimum && count <= group.maxSelect;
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
