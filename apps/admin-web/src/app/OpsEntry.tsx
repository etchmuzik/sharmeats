import Image from 'next/image';
import type { ReactNode } from 'react';

/** Shared frame for staff sign-in, MFA and password recovery. */
export function OpsEntry({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="ops-entry">
      <div className="entry-frame">
        <div className="entry-photo">
          <Image className="ops-wordmark" src="/ops/wordmark.svg" alt="Sharm Eats" width={154} height={35} unoptimized priority />
          <div className="entry-caption">
            <span>Sharm el-Sheikh</span>
            <strong>Operations</strong>
          </div>
        </div>
        <section className="entry-form">
          <div className="entry-fields">
            <h1>{title}</h1>
            {children}
          </div>
        </section>
      </div>
    </main>
  );
}
