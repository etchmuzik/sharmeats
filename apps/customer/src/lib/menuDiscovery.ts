import type { CartItemModifierChoice, MenuItem, MenuSection, VerticalId } from '../data/types';
import { validModifierCount } from './itemCustomization';
import { catalogSearchText, menuSearchWords } from './catalogSearch';

export function menuGroups(sections: MenuSection[], items: MenuItem[], query: string, vertical?: VerticalId) {
  const words = menuSearchWords(query, vertical);
  const groups = new Map(sections.map(section => [section.id, { section, items: [] as MenuItem[] }]));
  for (const item of items) {
    const group = groups.get(item.sectionId);
    if (!group) continue;
    if (words.length) {
      const text = catalogSearchText([group.section.name, item.name, item.description, item.unit, item.sku, item.barcode].join(' '));
      if (!words.every(spellings => spellings.some(word => text.includes(word)))) continue;
    }
    group.items.push(item);
  }
  return [...groups.values()].filter(group => group.items.length);
}

export function firstIncompleteGroup(item: MenuItem, choices: CartItemModifierChoice[]) {
  return item.modifiers.find(m => !validModifierCount(m, choices.filter(c => c.modifierId === m.id).length));
}
