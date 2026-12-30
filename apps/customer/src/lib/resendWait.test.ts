import { describe, expect, it, vi } from 'vitest';
import { RESEND_WAIT_SECONDS, resendClock, resendSecondsLeft } from './resendWait';
import { translateForLocale } from '../i18n';

vi.mock('../store/session', () => ({ useSession: {} }));

const sent = 1_800_000_000_000;

describe('waiting before another sign-in code', () => {
  it('waits the full minute sign-in asks for', () => {
    expect(RESEND_WAIT_SECONDS).toBe(60);
    expect(resendSecondsLeft(sent, sent)).toBe(60);
    expect(resendSecondsLeft(sent, sent + 42_000)).toBe(18);
    expect(resendSecondsLeft(sent, sent + 59_100)).toBe(1);
    expect(resendSecondsLeft(sent, sent + 60_000)).toBe(0);
  });

  it('is over when the person comes back from WhatsApp later', () => {
    expect(resendSecondsLeft(sent, sent + 300_000)).toBe(0);
  });

  it('does not hang when the phone clock moves back', () => {
    expect(resendSecondsLeft(sent, sent - 3_600_000)).toBe(0);
  });

  it('reads as a clock in every language', () => {
    expect(resendClock(60, 'en')).toBe('1:00');
    expect(resendClock(59, 'en')).toBe('0:59');
    expect(resendClock(7, 'ar')).toBe('٠:٠٧');
    for (const locale of ['en', 'ar', 'ru', 'it', 'de'] as const) {
      const time = resendClock(60, locale);
      const label = translateForLocale(locale, 'otp.resendCountdown', { time });
      expect(label).toContain(time);
      expect(label).not.toMatch(/[{}]/);
    }
  });
});
