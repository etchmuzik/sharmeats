import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { SUPPORT_WHATSAPP_DISPLAY, SUPPORT_WHATSAPP_PHONE, SUPPORT_WHATSAPP_URL } from './support';

describe('driver WhatsApp support line', () => {
  it('points at the Egyptian support number the landing site uses for rider applications', () => {
    expect(SUPPORT_WHATSAPP_PHONE).toBe('+201116331112');
    expect(SUPPORT_WHATSAPP_URL).toBe('https://wa.me/201116331112');
    expect(SUPPORT_WHATSAPP_DISPLAY.replace(/\D/g, '')).toBe('201116331112');
  });

  it('names the number in the sign-in help instead of an old WhatsApp conversation', () => {
    for (const locale of ['en', 'ar'] as const) {
      const text = translate(locale, 'signin.subtitle', { phone: SUPPORT_WHATSAPP_DISPLAY });
      expect(text).toContain(SUPPORT_WHATSAPP_DISPLAY);
      expect(text).not.toMatch(/original|الأصلية/);
      expect(translate(locale, 'signin.whatsappA11y', { phone: SUPPORT_WHATSAPP_DISPLAY })).toContain(SUPPORT_WHATSAPP_DISPLAY);
    }
  });
});
