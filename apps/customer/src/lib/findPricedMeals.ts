import { dishTerms, type SearchFilter } from './catalogSearch';
import { db } from '../data';
import type { MenuItem } from '../data/types';
import type { MealBudget } from './mealBudget';

export async function findPricedMeals(budget: MealBudget, filter?: SearchFilter, limit = 24): Promise<MenuItem[]> {
  const terms = budget.terms.length === 1 ? dishTerms(budget.terms[0]) : budget.terms;
  const groups = await Promise.all(terms.map(term =>
    db.menus.searchPriced(term, budget.amount, budget.inclusive, filter, limit)));
  const unique = new Map(groups.flat().map(item => [item.id, item]));
  return [...unique.values()].sort((a,b) => a.priceEgp - b.priceEgp || a.name.localeCompare(b.name)).slice(0, limit);
}
