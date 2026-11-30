import { db } from '../data';
import type { MenuItem } from '../data/types';
import type { MealBudget } from './mealBudget';

export async function findPricedMeals(budget: MealBudget): Promise<MenuItem[]> {
  const groups = await Promise.all(budget.terms.map(term =>
    db.menus.searchPriced(term, budget.amount, budget.inclusive)));
  const unique = new Map(groups.flat().map(item => [item.id, item]));
  return [...unique.values()].sort((a,b) => a.priceEgp - b.priceEgp || a.name.localeCompare(b.name)).slice(0,24);
}
