import { describe, expect, it } from 'vitest';
import {
  isSupportedLocale,
  localeDirection,
  localizedOperationalError,
  trackingNotificationCopy,
  translate,
  type TranslationKey,
} from './i18n';

describe('driver localization', () => {
  it('recognizes only supported persisted locale values', () => {
    expect(isSupportedLocale('en')).toBe(true);
    expect(isSupportedLocale('ar')).toBe(true);
    expect(isSupportedLocale('AR')).toBe(false);
    expect(isSupportedLocale(null)).toBe(false);
  });

  it('translates the same typed key in English and Arabic', () => {
    const key: TranslationKey = 'home.online';

    expect(translate('en', key)).toBe("You're online");
    expect(translate('ar', key)).toBe('أنت متصل الآن');
  });

  it('interpolates every repeated placeholder without changing identifiers', () => {
    expect(
      translate('ar', 'offer.acceptA11y', {
        restaurant: 'مطعم سينا',
        amount: '125',
      }),
    ).toBe('قبول العرض من مطعم سينا مقابل 125 ج.م');

    expect(translate('en', 'job.codeA11y', { code: 'SE-2048' })).toContain('SE-2048');
  });

  it('returns explicit local direction styles without requiring a native RTL restart', () => {
    expect(localeDirection('en')).toEqual({
      direction: 'ltr',
      textAlign: 'left',
      writingDirection: 'ltr',
    });
    expect(localeDirection('ar')).toEqual({
      direction: 'rtl',
      textAlign: 'right',
      writingDirection: 'rtl',
    });
  });

  it('maps known operational failures to actionable Arabic copy', () => {
    expect(
      localizedOperationalError('ar', 'signin', new Error('Invalid login credentials')),
    ).toBe('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
    expect(
      localizedOperationalError('ar', 'signin', new Error('Unable to validate email address: invalid format')),
    ).toBe('أدخل بريدًا إلكترونيًا صحيحًا.');
    expect(
      localizedOperationalError('ar', 'offerAccept', new Error('offer has expired')),
    ).toBe('لم يعد هذا العرض متاحًا. جارٍ تحديث العروض.');
    expect(
      localizedOperationalError(
        'ar',
        'location',
        new Error('Background location permission denied'),
      ),
    ).toBe('اسمح للموقع بالعمل طوال الوقت من الإعدادات لبدء التوصيل.');
  });

  it.each([
    'ALREADY_RESPONDED', 'ORDER_NO_LONGER_AVAILABLE', 'OFFER_EXPIRED',
    'NOT_YOUR_ASSIGNMENT', 'OFFER_CHANGED',
  ])('stops suggesting a retry for unavailable offer %s', message => {
    for (const locale of ['en', 'ar'] as const) {
      for (const action of ['offerAccept', 'offerDecline'] as const) {
        expect(localizedOperationalError(locale, action, { code: '23514', message }))
          .toBe(translate(locale, 'offer.noLongerAvailable'));
      }
    }
  });

  it('explains a scheduled dispatch window and checks shift eligibility without guessing a suspension', () => {
    for (const locale of ['en', 'ar'] as const) {
      expect(localizedOperationalError(locale, 'offerAccept', { message: 'SCHEDULED_DISPATCH_NOT_DUE' }))
        .toBe(locale === 'en'
          ? 'Too early to accept. Check this offer later or decline it.'
          : 'لسّه بدري على قبول الطلب ده. راجع العرض بعد شوية أو ارفضه.');
      for (const action of ['online', 'offerAccept'] as const) {
        expect(localizedOperationalError(locale, action, { code: '23514', message: 'DRIVER_NOT_ELIGIBLE' }))
          .toBe(translate(locale, 'offer.checkShift'));
      }
    }
  });

  it('distinguishes stale location, disabled services and actual permission failures before a shift', () => {
    for (const locale of ['en', 'ar'] as const) {
      expect(localizedOperationalError(locale, 'online', new Error('A fresh location is required to go online')))
        .toBe(translate(locale, 'presence.freshFix'));
      expect(localizedOperationalError(locale, 'online', new Error('Location services disabled')))
        .toBe(translate(locale, 'job.locationServices'));
      expect(localizedOperationalError(locale, 'online', new Error('Background location is required while online')))
        .toBe(translate(locale, 'presence.locationPermission'));
    }
  });

  it('keeps uncertain offer acknowledgements distinct from an expired session or failed status update', () => {
    for (const locale of ['en', 'ar'] as const) {
      for (const action of ['offerAccept', 'offerDecline'] as const) {
        expect(localizedOperationalError(locale, action, new Error('Network request failed')))
          .toBe(translate(locale, 'offer.responseUnknown'));
        expect(localizedOperationalError(locale, action, { message: 'JWT expired' }))
          .toBe(translate(locale, 'common.sessionExpired'));
      }
      expect(localizedOperationalError(locale, 'online', new Error('Failed to fetch')))
        .toBe(translate(locale, 'common.connectionRetry'));
    }
  });

  it('maps COD settlement errors to a cash-retry message, not the generic one', () => {
    // mig 202 F-06 codes must reach the driver as a retry prompt, not a raw
    // Postgres string or the catch-all "something went wrong".
    for (const locale of ['en', 'ar'] as const) {
      const retry = localizedOperationalError(
        locale,
        'jobComplete',
        new Error('COD_NOT_COLLECTABLE: order is out_for_delivery'),
      );
      expect(retry).not.toContain('COD_NOT_COLLECTABLE');
      expect(retry).not.toBe(translate(locale, 'job.generalError'));
      expect(retry).toBe(translate(locale, 'job.cashSettleRetry'));

      const mismatch = localizedOperationalError(
        locale,
        'jobComplete',
        new Error('COD_AMOUNT_MISMATCH'),
      );
      expect(mismatch).toBe(translate(locale, 'job.cashAmountMismatch'));
    }
  });

  it('keeps raw diagnostics out of the primary localized error', () => {
    const raw = 'PGRST204 internal driver_respond diagnostic';

    expect(localizedOperationalError('ar', 'offerAccept', new Error(raw))).toBe(
      'تعذر قبول العرض. حدّث العروض وحاول مرة أخرى.',
    );
    expect(localizedOperationalError('ar', 'offerAccept', new Error(raw))).not.toContain(raw);
    expect(localizedOperationalError('ar', 'avatarUpload', new Error(raw))).toBe(
      'تعذر رفع الصورة. حاول مرة أخرى.',
    );
  });

  it('builds the Android tracking notification from a background-safe stored locale', () => {
    expect(trackingNotificationCopy('ar')).toEqual({
      title: 'توصيل شارم إيتس جارٍ',
      body: 'تتم مشاركة موقعك المباشر أثناء التوصيل النشط.',
    });
    expect(trackingNotificationCopy('unexpected')).toEqual({
      title: 'Sharm Eats delivery in progress',
      body: 'Sharing your live location for the active delivery.',
    });
  });

  it('localizes the structured cash-change instruction without changing amounts', () => {
    expect(
      translate('en', 'cashChange.instruction', { tender: 600, change: 28 }),
    ).toBe('Customer will pay 600 EGP. Bring 28 EGP change.');
    expect(
      translate('ar', 'cashChange.instruction', { tender: 600, change: 28 }),
    ).toBe('سيدفع العميل 600 ج.م. أحضر 28 ج.م فكة.');
  });
});

it('explains a kitchen hold reported while accepting an offer or confirming pickup in each language', () => {
  const held = { code: '23514', message: 'CUSTOMER_ITEM_DECISION_PENDING' };
  expect(localizedOperationalError('ar', 'offerAccept', held)).toContain('العرض متوقف');
  expect(localizedOperationalError('ar', 'jobUpdate', held)).toContain('استنى');
  expect(localizedOperationalError('en', 'offerAccept', held)).toContain('offer is on hold');
  expect(localizedOperationalError('en', 'jobUpdate', held)).toContain('Wait before going');
});
