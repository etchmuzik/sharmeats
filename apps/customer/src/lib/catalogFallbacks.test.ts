import { expect, it } from 'vitest';
import { hotelNameSuggestions } from './hotelSuggestions';
import { dishCaption, dishIllustration } from './dishIllustrations';

it('suggests spellings without claiming verified hotel locations', () => {
  expect(hotelNameSuggestions('Hilton')).toEqual(hotelNameSuggestions('هِيـلتون'));
  expect(hotelNameSuggestions('Sharm double TREE')).toEqual([expect.stringContaining('Hilton')]);
  expect(hotelNameSuggestions('unlisted')).toEqual([]);
});

it('only illustrates the original merchant and exact title', () => {
  expect(dishIllustration('other', 'Milkshake')).toBeUndefined();
  expect(dishIllustration('tejano-s-grill-house', 'Milkshake large')).toBeUndefined();
  expect(dishIllustration('tejano-s-grill-house', 'Milkshake')?.index).toBe(9);
  expect(dishCaption(key => key, 'tejano-s-grill-house', 'Taco Brisket')).toBe('dishes.tacoBrisket');
});
