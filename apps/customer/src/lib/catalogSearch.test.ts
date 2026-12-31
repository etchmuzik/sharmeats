import { describe, expect, it } from 'vitest';
import type { ItemFlag, MenuItem } from '../data/types';
import {
  dishTerms,
  escapeCatalogPattern,
  itemMatchesEveryFlag,
  orderCatalogItems,
} from './catalogSearch';

const item = (id: string, flags: ItemFlag[] = []): MenuItem => ({
  id,
  restaurantId: `restaurant-${id}`,
  sectionId: 'section',
  name: `Item ${id}`,
  description: '',
  priceEgp: 100,
  image: '',
  flags,
  isAvailable: true,
  modifiers: [],
});

describe('escapeCatalogPattern', () => {
  it('treats SQL and PostgREST wildcard characters as literal search text', () => {
    expect(escapeCatalogPattern(String.raw`50%_*off\today`)).toBe(
      String.raw`50\%\_\*off\\today`,
    );
  });
});

describe('orderCatalogItems', () => {
  it('restores ranked RPC order after the hydration query', () => {
    expect(orderCatalogItems(['b', 'a'], [item('a'), item('b')]).map((entry) => entry.id))
      .toEqual(['b', 'a']);
  });

  it('drops rows not requested by the visibility-scoped RPC', () => {
    expect(orderCatalogItems(['a'], [item('a'), item('hidden')]).map((entry) => entry.id))
      .toEqual(['a']);
  });
});

describe('itemMatchesEveryFlag', () => {
  it('requires one available dish to carry every selected dietary flag', () => {
    const dish = item('a', ['vegetarian', 'glutenfree']);

    expect(itemMatchesEveryFlag(dish, ['vegetarian', 'glutenfree'])).toBe(true);
    expect(itemMatchesEveryFlag(dish, ['vegetarian', 'spicy'])).toBe(false);
  });
});

describe('dish aliases in Browse', () => {
  it.each([['pizza','بيتزا'], ['burger','برجر'], ['burger','برغر'], ['koshari','كشري'], ['pasta','مكرونه']])(
    'links %s to %s in either direction, prioritizing what was typed', (english, arabic) => {
      expect(dishTerms('  ' + english.toUpperCase())[0]).toBe(english);
      expect(dishTerms(english)).toContain(arabic);
      expect(dishTerms(arabic)[0]).toBe(arabic);
      expect(dishTerms(arabic)).toContain(english);
    });
  it('keeps multi-word merchant names and unknown terms literal', () => {
    expect(dishTerms('Pizza Paradise')).toEqual(['pizza paradise']);
    expect(dishTerms('مطعم كشري')).toEqual(['مطعم كشري']);
    expect(dishTerms('Caffè del Mare')).toEqual(['caffè del mare']);
    expect(dishTerms('Pepsi')).toEqual(['pepsi']);
  });
  it.each([
    ['ПИЦЦА', 'pizza', 'بيتزا'], ['gamberi', 'shrimp', 'جمبري'], ['Hähnchen', 'chicken', 'فراخ'],
    ['caffe', 'coffee', 'قهوة'], ['قهوه', 'coffee', 'قهوة'], ['بِيتـزا', 'pizza', 'بيتزا'],
  ])('finds English and Arabic dishes for %s with at most three terms', (input, english, arabic) => {
    expect(dishTerms(input)).toEqual([input.toLowerCase(), english, arabic]);
  });
  it('keeps existing bilingual fan-out when the input is already a primary term', () => {
    expect(dishTerms('pizza')).toEqual(['pizza', 'بيتزا']);
    expect(dishTerms('سمك')).toEqual(['سمك', 'fish']);
    expect(dishTerms('برغر')).toEqual(['برغر', 'burger', 'برجر']);
  });
});
