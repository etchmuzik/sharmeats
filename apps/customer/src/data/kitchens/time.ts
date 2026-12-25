const CAIRO = 'Africa/Cairo';
const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: CAIRO, calendar: 'gregory', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function localClockAsUtc(instant: number): number {
  const parts = Object.fromEntries(partsFormatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
}

function latinDigits(value: string): string {
  return value.trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16));
}

/** Accepts only a real, unambiguous minute on the Cairo clock, regardless of the guest's device timezone. */
export function cairoLocalToIso(date: string, time: string): string | null {
  const day = latinDigits(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const clock = latinDigits(time).match(/^(\d{2}):(\d{2})$/);
  if (!day || !clock) return null;
  const [, year, month, dayOfMonth] = day.map(Number);
  const [, hour, minute] = clock.map(Number);
  const naive = Date.UTC(year, month - 1, dayOfMonth, hour, minute);
  const normalized = new Date(naive);
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() !== month - 1 ||
      normalized.getUTCDate() !== dayOfMonth || hour > 23 || minute > 59) return null;

  // A change of offset can skip a wall-clock hour or give it two meanings.
  const oneDay = 86_400_000;
  const offsets = new Set([naive - oneDay, naive + oneDay].map(ms => localClockAsUtc(ms) - ms));
  const matches = [...offsets].map(offset => naive - offset).filter(ms => localClockAsUtc(ms) === naive);
  return matches.length === 1 ? new Date(matches[0]).toISOString() : null;
}

export function formatKitchenTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
    timeZone: CAIRO, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}
