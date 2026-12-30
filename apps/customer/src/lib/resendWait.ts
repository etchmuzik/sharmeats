import { formatLocalizedNumber } from '../i18n/interpolation';
import type { Locale } from '../store/session';

/** Sign-in refuses a second code to the same number inside a minute, so the button waits as long. */
export const RESEND_WAIT_SECONDS = 60;

/**
 * Whole seconds until another code may be asked for. Read from the clock, not
 * counted down: timers stop while the person is in WhatsApp looking for the code.
 */
export function resendSecondsLeft(sentAt: number, now: number): number {
  // The phone's clock was moved back: let them ask, rather than wait an hour.
  if (now < sentAt) return 0;
  return Math.max(0, Math.ceil(RESEND_WAIT_SECONDS - (now - sentAt) / 1000));
}

/** 60 -> "1:00", 7 -> "0:07", in the locale's own digits. */
export function resendClock(seconds: number, locale: Locale): string {
  const minutes = formatLocalizedNumber(Math.floor(seconds / 60), locale);
  return `${minutes}:${formatLocalizedNumber(seconds % 60, locale, { minimumIntegerDigits: 2 })}`;
}
