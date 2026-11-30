'use client';

import { useMerchantLanguage } from './MerchantLanguage';
import { MerchantBrand } from './MerchantShell';

export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-lg bg-sand/70 ${className}`} />;
}

export function OrderQueueSkeleton() {
  const { text, direction, language } = useMerchantLanguage();
  return (
    <div className="merchant-workspace" dir={direction} lang={language} aria-busy="true" aria-label={text('Loading the order board', 'جارٍ تحميل لوحة الطلبات')}>
      <header className="merchant-mast"><div className="merchant-wrap merchant-mast-inner"><MerchantBrand /></div></header>
      <main className="merchant-wrap">
        <div className="merchant-identity"><Skeleton className="h-10 w-48" /></div>
        <div className="merchant-title-row"><Skeleton className="h-12 w-56" /></div>
        <div className="merchant-lanes">
          {[0, 1, 2].map((lane) => (
            <section key={lane} className="merchant-lane">
              <Skeleton className="mb-3 h-8 w-28" />
              <div className="merchant-ticket">
                <Skeleton className="mb-3 h-5 w-24" />
                <Skeleton className="mb-2 h-3 w-full" />
                <Skeleton className="mb-4 h-3 w-2/3" />
                <Skeleton className="h-10 w-full" />
              </div>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
