import { describe, expect, it } from 'vitest';
import {
  dictionaries,
  localeDirection,
  signInErrorKey,
  nextLocale,
  normalizeLocale,
  supportedLocales,
  translate,
  type TranslationKey,
} from './i18n';

describe('restaurant operational translations', () => {
  it('ships the supported English and Arabic locales', () => {
    expect(supportedLocales).toEqual(['en', 'ar']);
  });

  it('keeps every locale complete and non-empty', () => {
    const englishKeys = Object.keys(dictionaries.en).sort();

    for (const locale of supportedLocales) {
      expect(Object.keys(dictionaries[locale]).sort()).toEqual(englishKeys);
      expect(Object.values(dictionaries[locale]).every((value) => value.trim().length > 0)).toBe(
        true,
      );
    }
  });

  it('interpolates operational values without changing order codes or numerals', () => {
    expect(
      translate('ar', 'order.openA11y', {
        code: 'A4F2',
        amount: 325,
        payment: translate('ar', 'payment.cash'),
      }),
    ).toBe('فتح الطلب A4F2، 325 EGP، الدفع نقداً عند الاستلام');
  });

  it('builds a localized partial brand-update failure without changing counts or names', () => {
    expect(
      translate('ar', 'home.brandUpdatePartial', {
        updated: 1,
        total: 3,
        failures: translate('ar', 'home.brandFailure', {
          brand: 'Smash',
          cause: translate('ar', 'home.updateFailed'),
        }),
      }),
    ).toBe('التغييرات المؤكدة 1 من 3.\nSmash — تعذر التحديث');
  });

  it('returns the expected reading direction', () => {
    expect(localeDirection('en')).toBe('ltr');
    expect(localeDirection('ar')).toBe('rtl');
  });

  it('switches between the two operational locales', () => {
    expect(nextLocale('en')).toBe('ar');
    expect(nextLocale('ar')).toBe('en');
  });

  it('normalizes persisted values defensively', () => {
    expect(normalizeLocale('ar')).toBe('ar');
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('AR')).toBe('en');
    expect(normalizeLocale(null)).toBe('en');
  });

  it('requires a valid typed translation key at runtime', () => {
    const key: TranslationKey = 'queue.new';
    expect(translate('ar', key)).toBe('جديد');
  });

  it('localizes the tier screen labels rather than shipping English into Arabic', () => {
    // These were hardcoded in app/tier.tsx until 2026-08-17 and silently
    // rendered English inside an RTL screen. Assert a few of the values that
    // interpolate, since those are the ones a naive translation breaks.
    expect(translate('ar', 'tier.heading', { tier: translate('ar', 'tier.nameGold') })).toBe(
      'المستوى ذهبي',
    );
    expect(translate('ar', 'tier.ordersToNext', { count: 7 })).toBe('7 طلبات إضافية للمستوى التالي');
    expect(translate('en', 'tier.progressValueTop')).toBe('Top tier reached');
  });

  it('localizes sign-in, chat and boot copy', () => {
    for (const key of [
      'signin.title',
      'signin.subtitle',
      'signin.forgotLink',
      'chat.inputPlaceholder',
      'chat.emptyHint',
      'boot.backendTitle',
      'kyc.permissionBody',
    ] as const) {
      // Arabic must differ from English: an untranslated copy-paste is the
      // failure this catches, and the parity test above cannot see it.
      expect(translate('ar', key)).not.toBe(translate('en', key));
    }
  });

  it('localizes the copy that was still hardcoded English', () => {
    // Found 2026-11-29 while adding a language switch to the sign-in gate: these
    // literals bypassed t(), so a staffer who chose Arabic (via the header's
    // switch) still got English islands on the gate, the KYC screen and the
    // crash screen. The parity test above cannot see a literal that never
    // entered the table, so pin that each now has a real Arabic value.
    for (const key of [
      'signin.agreementPrefix',
      'kyc.statusApproved',
      'kyc.statusRejected',
      'kyc.statusPending',
      'kyc.uploadPhoto',
      'kyc.replacePhoto',
      'kyc.docCommercialReg',
      'kyc.docTaxCard',
      'kyc.docFoodLicense',
      'errorBoundary.title',
      'errorBoundary.body',
      'errorBoundary.retry',
      'errorBoundary.home',
    ] as const) {
      expect(translate('ar', key)).not.toBe(translate('en', key));
    }
  });

  it('labels the language switch with endonyms, identical in both locales', () => {
    // The OPPOSITE of the test above, on purpose. The switch names the language
    // it switches TO, in that language's own script. The case that matters is a
    // staffer who cannot read Arabic stuck in the Arabic UI: they must see
    // "English" to get out. Translating it to "الإنجليزية" would strand exactly
    // the person the switch exists for, so these must never be "translated".
    expect(translate('en', 'locale.labelArabic')).toBe('العربية');
    expect(translate('ar', 'locale.labelArabic')).toBe('العربية');
    expect(translate('en', 'locale.labelEnglish')).toBe('English');
    expect(translate('ar', 'locale.labelEnglish')).toBe('English');
  });

  it("falls back to English for the error boundary's copy", () => {
    // The root ErrorBoundary can mount above LocaleProvider, where it resolves
    // strings with translate('en', ...) instead of throwing from useLocale().
    // Pin the fallback text so that path never renders a raw key or blank.
    expect(translate('en', 'errorBoundary.title')).toBe('Something went wrong');
    expect(translate('en', 'errorBoundary.retry')).toBe('Retry');
    expect(translate('en', 'errorBoundary.home')).toBe('Home');
  });
});

describe('restaurant sign-in failure copy', () => {
  it.each([
    [{ code: 'invalid_credentials' }, 'signin.invalidCredentials'],
    [{ code: 'email_not_confirmed' }, 'signin.emailUnconfirmed'],
    [{ status: 429 }, 'signin.rateLimit'],
    [{ name: 'AuthRetryableFetchError' }, 'signin.networkError'],
    [new TypeError('Network request failed'), 'signin.networkError'],
    [new Error('Sensitive backend diagnostic'), 'signin.error'],
    [null, 'signin.error'],
  ])('returns a translation key for %j', (error, expected) => {
    const key = signInErrorKey(error);
    expect(key).toBe(expected);
    expect(translate('ar', key)).toMatch(/[ء-ي]/);
    expect(translate('en', key)).not.toContain('Sensitive');
  });
});
