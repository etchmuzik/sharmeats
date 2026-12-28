import type { MealBatch } from '../data/kitchens/types';
import { toE164, toLatinDigits } from '../lib/phoneInput';

/** Match the RPC's canonical form and keep Egyptian mobile and +/00 international input. */
export function kitchenContactPhone(value: string): string | null {
  const raw = toLatinDigits(value).trim();
  // Reject letters and misplaced plus signs before toE164 removes formatting.
  if (!/^\+?[0-9 ()-]+$/.test(raw)) return null;
  const phone = toE164(raw);
  return /^\+[1-9][0-9]{7,14}$/.test(phone) ? phone : null;
}

export function wholeNumber(text: string, max: number): number | null {
  const digits = toLatinDigits(text.trim());
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : null;
}

export function availableToCustomer(batch: Pick<MealBatch, 'portions_left' | 'max_per_customer' | 'customer_remaining'>): number | null {
  // A pre-303 catalogue cannot safely describe a customer's allowance.
  if (!Number.isInteger(batch.max_per_customer) || !Number.isInteger(batch.customer_remaining)) return null;
  return Math.min(batch.portions_left, batch.max_per_customer, batch.customer_remaining);
}

/** A cook's explicit edit is never silently changed, even after resizing. */
export function defaultBatchLimit(portions: number): string {
  return String(Number.isInteger(portions) && portions > 0 ? Math.min(4, portions) : 4);
}
