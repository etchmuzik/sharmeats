import { describe, expect, it } from 'vitest';
import { parseMealBudget } from './mealBudget';
describe('meal budgets', () => {
  it.each(['Seafood under EGP 200','سمك بأقل من ٢٠٠ جنيه','سمك تحت ۲۰۰'])('reads %s', value => {
    expect(parseMealBudget(value)).toMatchObject({amount:200, inclusive:false});
    expect(parseMealBudget(value)?.terms).toContain('fish');
  });
  it('keeps a budget without a food, and keeps inclusive prices', () => {
    expect(parseMealBudget('up to 100')).toEqual({terms:[''],amount:100,inclusive:true});
    expect(parseMealBudget('قهوة لحد ٤٥')).toMatchObject({amount:45,inclusive:true});
  });
  it('leaves regular searches alone', () => {
    expect(parseMealBudget('kitchen 24')).toBeNull();
    expect(parseMealBudget('under 10 USD')).toBeNull();
  });
});
