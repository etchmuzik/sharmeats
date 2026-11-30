import type { Job } from './jobs';

export function jobPaymentLabel(job: Pick<Job, 'status' | 'payment_status' | 'payment_method'>) {
  if (job.payment_status === 'refunded') return 'job.paymentRefunded';
  if (job.payment_status === 'paid') return job.payment_method === 'cash_on_delivery' ? 'job.cashRecorded' : 'job.paidCard';
  if (job.status === 'cancelled' || job.status === 'rejected') return 'job.noCollection';
  if (job.payment_status !== 'pending' || job.payment_method !== 'cash_on_delivery') return 'job.noCashPayment';
  return job.status === 'delivered' ? 'job.cashUnrecorded' : 'job.collectCash';
}
