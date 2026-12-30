import type { CartItemModifierChoice, MenuItem, MenuSection } from '../data/types';
import { validModifierCount } from './itemCustomization';

function terms(text: string) {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, digit => String(digit.charCodeAt(0) & 15))
    .normalize('NFD').replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, '').toLowerCase().trim();
}

export function menuGroups(sections: MenuSection[], items: MenuItem[], query: string) {
  const words = terms(query).split(/\s+/).filter(Boolean);
  const groups = new Map(sections.map(section => [section.id, { section, items: [] as MenuItem[] }]));
  for (const item of items) {
    const group = groups.get(item.sectionId);
    if (!group) continue;
    if (words.length) {
      const text = terms([group.section.name, item.name, item.description, item.unit, item.sku, item.barcode].join(' '));
      if (!words.every(word => text.includes(word))) continue;
    }
    group.items.push(item);
  }
  return [...groups.values()].filter(group => group.items.length);
}

export function firstIncompleteGroup(item: MenuItem, choices: CartItemModifierChoice[]) {
  return item.modifiers.find(m => !validModifierCount(m, choices.filter(c => c.modifierId === m.id).length));
}
