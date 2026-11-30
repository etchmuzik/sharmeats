export type MealBudget = { terms: string[]; amount: number; inclusive: boolean };

export const seafoodTerms = ['fish', 'shrimp', 'سمك', 'جمبري', 'seafood'];

export function parseMealBudget(input: string): MealBudget | null {
  const normalized = input.trim().toLowerCase()
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/[أإآ]/g, 'ا').replace(/٬/g, '').replace(/٫/g, '.');
  const limit = normalized.match(/(?:^|\s)(under|less than|below|up to|at most|ب?اقل من|تحت|لحد|بحد اقصى|unter|bis zu|meno di|fino a|a meno di|меньше|до)\s*(?:egp\s*)?(\d+(?:\.\d{1,2})?)(?:\s*(?:egp|جنيه(?:ات)?|ج\.?م\.?))?\s*$/u);
  if (!limit) return null;
  const phrase = normalized.slice(0, limit.index).trim();
  const lookup: Record<string,string[]> = {
    seafood: seafoodTerms, fisch: seafoodTerms, pesce: seafoodTerms, рыба: seafoodTerms, fish: seafoodTerms, 'سمك': seafoodTerms, 'سي فود': seafoodTerms,
    coffee: ['coffee','قهوة'], 'قهوة': ['قهوة','coffee'],
    koshary: ['koshary','koshari','كشري'], 'كشري': ['كشري','koshary','koshari'],
  };
  const amount = Number(limit[2]);
  if (!Number.isFinite(amount) || amount > 2147483647) return null;
  return { terms: Object.hasOwn(lookup, phrase) ? lookup[phrase] : [phrase], amount,
    inclusive: ['up to','at most','لحد','بحد اقصى','bis zu','fino a','до'].includes(limit[1]) };
}
