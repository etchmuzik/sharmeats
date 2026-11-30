import type { RestaurantLocale } from './i18n';

export function kitchenTime(instant: string | number, locale: RestaurantLocale, withDate = false): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit',
    ...(withDate ? { weekday: 'short', day: 'numeric', month: 'short' } as const : {}),
  }).format(date);
}
