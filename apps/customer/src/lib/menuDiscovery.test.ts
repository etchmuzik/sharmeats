import { expect, it } from 'vitest';
import type { MenuItem } from '../data/types';
import { firstIncompleteGroup, menuGroups } from './menuDiscovery';
import { choiceForOption } from './itemCustomization';

const sections = [{ id: 'meals', name: 'Meals' }, { id: 'drinks', name: 'Drinks' }];
const item: MenuItem = {
  id: '1', name: 'بيتزا', sectionId: 'meals', restaurantId: 'kitchen', description: 'Basil',
  image: '', flags: [], isAvailable: true, priceEgp: 90, modifiers: [
    { id: 'size', name: 'Size', required: true, minSelect: 0, maxSelect: 1,
      options: [{ id: 'small', name: 'Small', priceDeltaEgp: 0 }] },
    { id: 'toppings', name: 'Toppings', required: false, minSelect: 2, maxSelect: 4, style: 'addons',
      options: [{ id: 'olive', name: 'Olives', priceDeltaEgp: 5, maxQuantity: 3 }] },
  ],
};
const drink = { ...item, name: 'Caffè', id: '2', description: 'Iced', sectionId: 'drinks' };

it('finds Arabic and Latin dishes, matching sections, names and descriptions in any order', () => {
  const find = (query: string) => menuGroups(sections, [drink, item], query).flatMap(group => group.items.map(i => i.id));
  expect(find('   ')).toEqual(['1', '2']);
  expect(find('بِيتـزا')).toEqual(['1']);
  expect(find('iced caffe')).toEqual(['2']);
  expect(find('BASIL meals')).toEqual(['1']);
  expect(find('basil drinks')).toEqual([]);
});
it('guides the customer to required choices without counting repeated portions as distinct options', () => {
  const [size, toppings] = item.modifiers;
  const small = choiceForOption(size, size.options[0]);
  expect(firstIncompleteGroup(item, [])).toBe(size);
  expect(firstIncompleteGroup(item, [small])).toBeUndefined();
  expect(firstIncompleteGroup(item, [small, choiceForOption(toppings, toppings.options[0], 2)])).toBe(toppings);
});

it('matches pack sizes, separate units, identifiers and equivalent digits', () => {
  const eggs = { ...item, name: 'Farm eggs بيض', unit: '٣٠ pcs', sku: 'GH61', barcode: '4528' };
  for (const query of ['بيض 30', 'eggs ۳۰', 'eggs ٣٠', 'gh٦١', '۴۵۲۸']) {
    expect(menuGroups(sections, [eggs], query)[0].items).toEqual([eggs]);
  }
});

it('carries multilingual search into the menu and requires every word on the same item', () => {
  const find = (query: string) => menuGroups(sections, [drink, item], query).flatMap(group => group.items.map(i => i.id));
  expect(find('pizza basil')).toEqual(['1']);
  expect(find('Пицца')).toEqual(['1']);
  expect(find('قَهْوَة iced')).toEqual(['2']);
  expect(find('Kaffee')).toEqual(['2']);
  expect(find('pizza iced')).toEqual([]);
});

it('looks up a local brand in either script and keeps the requested pack size', () => {
  const small = { ...drink, name: 'Pepsi', unit: '330 ml' };
  const large = { ...drink, id: '3', name: 'بيبسي', unit: '١٠٠٠ ml' };
  const find = (query: string) => menuGroups(sections, [small, large], query).flatMap(group => group.items);
  expect(find('بيبسي ٣٣٠')).toEqual([small]);
  expect(find('Pepsi 1000')).toEqual([large]);
  expect(find('Pepsi 500')).toEqual([]);
});

it('keeps ambiguous grocery translations out of home cooking and Italian restaurant menus', () => {
  const home = [{ id: 'meals', name: 'أكل بيتي' }];
  expect(menuGroups(home, [item], 'Beyti', 'food')).toEqual([]);
  expect(menuGroups(home, [item], 'بيتي', 'food')[0].items).toEqual([item]);
  expect(menuGroups(sections, [{ ...item, description: 'Molto piccante' }], 'مولتو', 'food')).toEqual([]);
  const milk = { ...drink, name: 'لبن بيتي' };
  const snack = { ...drink, name: 'Molto' };
  expect(menuGroups(sections, [milk], 'Beyti', 'grocery')[0].items).toEqual([milk]);
  expect(menuGroups(sections, [snack], 'مولتو', 'grocery')[0].items).toEqual([snack]);
});

it('keeps non-orderable guide dishes visible by section and multilingual search', () => {
  const guideDish = { ...item, isAvailable: false, name: 'Pizza Margherita' };
  for (const query of ['', 'Meals', 'pizza', 'بيتزا', 'Пицца']) {
    expect(menuGroups(sections, [guideDish], query, 'food')).toEqual([{ section: sections[0], items: [guideDish] }]);
  }
});
