'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { SignOutButton } from '../SignOutButton';
import { Skeleton } from '../Skeleton';

export type FinanceOperator = { operatorId: string; displayName: string };
type Access = 'loading' | 'error' | 'unauthorized' | FinanceOperator;

// Keep statements, credit decisions and receipt forms scoped to one verified operator.
export function FinanceAccess({ children }: { children: (operator: FinanceOperator) => ReactNode }) {
  const router = useRouter();
  const [access, setAccess] = useState<Access>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const db = createSupabaseBrowserClient();
    let active = true;
    let version = 0;
    let actor: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const request = ++version;
      const current = () => active && request === version;
      try {
        const { data, error } = await db.auth.getSession();
        if (!current()) return;
        if (error) throw error;
        if (!data.session) { router.replace('/login'); return; }
        const operatorId = data.session.user.id;
        actor = operatorId;
        const result = resolveAdminOnlyAccess(await db.from('users').select('role, display_name').eq('id', operatorId).single());
        if (current()) setAccess(result.state === 'allowed' ? { operatorId, displayName: result.displayName } : result.state);
      } catch {
        if (current()) setAccess('error');
      }
    }
    const { data: { subscription } } = db.auth.onAuthStateChange((event, session) => {
      if (!active || event === 'INITIAL_SESSION' || (event === 'SIGNED_IN' && actor === session?.user.id)) return;
      version++;
      clearTimeout(timer);
      setAccess('loading');
      if (!session) { router.replace('/login'); return; }
      // Avoid running a Supabase read inside its auth callback.
      actor = session.user.id;
      timer = setTimeout(() => { void check(); }, 0);
    });
    void check();
    return () => { active = false; clearTimeout(timer); subscription.unsubscribe(); };
  }, [router, retry]);

  if (typeof access === 'object') return <div key={access.operatorId}>{children(access)}</div>;
  if (access === 'loading') return <main aria-busy="true" className="mx-auto max-w-5xl space-y-3 p-6">
    <Skeleton className="h-5 w-40" />
    {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
  </main>;
  return <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
    <div className="max-w-md">
      <h1 role="alert" className="text-xl font-bold">{access === 'error' ? 'Could not verify finance access' : 'Admin only'}</h1>
      <p className="mt-2 text-ink2">{access === 'error' ? 'Check your connection and try again.' : 'Finance requires an admin account.'}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        {access === 'error' && <button type="button" className="rounded-lg bg-ink px-4 py-2 font-semibold text-white"
          onClick={() => { setAccess('loading'); setRetry(n => n + 1); }}>Retry</button>}
        <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">Back to dispatch</Link>
        <SignOutButton />
      </div>
    </div>
  </main>;
}
