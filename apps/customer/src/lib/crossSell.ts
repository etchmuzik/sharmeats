import type { MenuItem } from '../data/types';
import { isItemOrderable } from './menuStockRefresh';

export function isCrossSellEligible(item: MenuItem): boolean {
  if (!isItemOrderable(item)) return false;
  return item.modifiers.every((m) => !m.required && !m.options.some(o => o.isDefault));
}
