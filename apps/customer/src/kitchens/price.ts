import type { Locale } from '../store/session';

/** Meal and chef prices can include piastres. Preserve the provider's quoted amount. */
export function kitchenPrice(amount: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : locale, {
    style: 'currency', currency: 'EGP', minimumFractionDigits: 0, maximumFractionDigits: 2,
  }).format(amount);
}
