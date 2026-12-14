import { describe, expect, it } from 'vitest';
import { dishCount, parseQuickMenu } from './quickMenu';

describe('parseQuickMenu', () => {
  it('reads sections and dishes in English and Arabic', () => {
    const menu = parseQuickMenu(`Sandwiches:
Foul sandwich - 15
طعمية ٢٠
# Mains
Koshary large 60 EGP
Grilled chicken: 180.00`);
    expect(menu.sections).toEqual([
      { name: 'Sandwiches', dishes: [{ name: 'Foul sandwich', price: 15 }, { name: 'طعمية', price: 20 }] },
      { name: 'Mains', dishes: [{ name: 'Koshary large', price: 60 }, { name: 'Grilled chicken', price: 180 }] },
    ]);
    expect(menu.skipped).toEqual([]);
    expect(dishCount(menu)).toBe(4);
  });

  it('puts dishes before any heading in a default section', () => {
    expect(parseQuickMenu('Tea 10').sections).toEqual([{ name: 'Menu', dishes: [{ name: 'Tea', price: 10 }] }]);
  });

  it('reports lines it cannot price instead of guessing', () => {
    const menu = parseQuickMenu('Soup of the day\nWater 0\nCaviar 99999\n7up 25');
    expect(menu.skipped.map((s) => s.line)).toEqual([1, 2, 3]);
    expect(menu.sections[0].dishes).toEqual([{ name: '7up', price: 25 }]);
  });

  it('merges repeated headings and drops empty sections', () => {
    const menu = parseQuickMenu('Drinks:\nDesserts:\nDrinks:\nCola 20');
    expect(menu.sections).toEqual([{ name: 'Drinks', dishes: [{ name: 'Cola', price: 20 }] }]);
  });
});
