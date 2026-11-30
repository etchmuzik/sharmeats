import { expect, it } from 'vitest';
import { jobPaymentLabel } from './jobPayment';
import { translate } from './i18n';

it('distinguishes the recorded receipt from collecting or confirming historical cash', () => {
  const cash = { status: 'out_for_delivery', payment_method: 'cash_on_delivery', payment_status: 'pending' } as const;
  expect(jobPaymentLabel(cash)).toBe('job.collectCash');
  expect(jobPaymentLabel({ ...cash, status: 'delivered' })).toBe('job.cashUnrecorded');
  const paid = jobPaymentLabel({ ...cash, status: 'delivered', payment_status: 'paid' });
  expect(translate('en', paid, { amount: 330 })).toBe('Cash payment recorded · 330 EGP');
  expect(translate('ar', paid, { amount: 330 })).toBe('تم تسجيل استلام النقدية · 330 ج.م');
  for (const status of ['cancelled', 'rejected'] as const) expect(jobPaymentLabel({ ...cash, status })).toBe('job.noCollection');
  expect(jobPaymentLabel({ ...cash, payment_status: 'refunded' })).toBe('job.paymentRefunded');
  expect(jobPaymentLabel({ ...cash, payment_status: 'failed' })).toBe('job.noCashPayment');
  expect(jobPaymentLabel({ ...cash, payment_method: 'card', payment_status: 'pending' })).toBe('job.noCashPayment');
  expect(jobPaymentLabel({ ...cash, payment_method: 'card', payment_status: 'paid' })).toBe('job.paidCard');
});
