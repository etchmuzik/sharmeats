'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { branchLabel, type Application } from '@/lib/brands';
import { useMerchantLanguage } from './MerchantLanguage';
import { MerchantApplication } from './MerchantShell';

// These pages are statically exported. Read the URL inside a Suspense boundary
// so a same-page link or browser Back also re-resolves the requested branch.
export function useRequestedBranch() {
  const ids = useSearchParams().getAll('brand');
  if (ids.length > 1) return '';
  return ids[0] ?? null;
}

export function MissingBranch() {
  const { text } = useMerchantLanguage();
  return (
    <MerchantApplication signOut>
      <h1 className="text-xl font-bold">{text('This branch is unavailable to your account.', 'هذا الفرع غير متاح لحسابك.')}</h1>
      <Link href="/" className="underline">{text('Back to dashboard', 'العودة إلى لوحة التحكم')}</Link>
    </MerchantApplication>
  );
}

export function ApplicationLinks({ applications, current, hasBoard }: {
  applications: Application[]; current?: string; hasBoard?: boolean;
}) {
  const { text } = useMerchantLanguage();
  if (!applications.length || (current && !hasBoard && applications.length === 1)) return null;
  return (
    <nav aria-label={text('Branch applications', 'طلبات الفروع')} className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-3 text-sm">
      {current && hasBoard && <Link href="/" className="p-2 font-bold underline">{text('Back to order board', 'العودة إلى لوحة الطلبات')}</Link>}
      <strong>{text('Applications', 'طلبات الانضمام')}</strong>
      {applications.map(application => (
        <Link key={application.restaurant_id} href={'/?brand=' + encodeURIComponent(application.restaurant_id)}
          aria-current={application.restaurant_id === current ? 'page' : undefined}
          className="rounded-lg border border-line px-3 py-2 font-semibold text-accent hover:underline aria-[current=page]:bg-bg">
          <bdi>{branchLabel(application.restaurants)}</bdi> · {application.phase === 'rejected'
            ? text('Needs changes', 'يتطلب تعديلات') : text('Under review', 'قيد المراجعة')}
        </Link>
      ))}
    </nav>
  );
}
