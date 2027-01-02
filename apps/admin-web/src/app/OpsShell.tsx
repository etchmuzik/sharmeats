'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShiftTools } from './shift/ShiftTools';
import { Icon } from './Icon';
import { usePathname, useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { reviewFragment } from '@/lib/dispatchReview';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { resolveOpsAccess } from '@/lib/webState';
import { useOpsLanguage } from '@/lib/opsLanguage';
import {
  NAV_GROUPS,
  activeNavHref,
  isChromelessRoute,
  visibleNavItems,
  type NavItem,
} from './navItems';

const arNav = { Operations: 'العمليات', Catalogue: 'الكتالوج', Money: 'المالية' };

type Access = { path: string; state: 'allowed'; role: 'admin' | 'dispatcher'; name: string; id: string; permissions: 'offline' | 'verify' | string[] }
  | { path: string; state: 'retry' | 'denied' | 'redirecting' };

function invalidSession(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: string; code?: string };
  return name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired', 'refresh_token_not_found',
    'refresh_token_already_used', 'user_not_found', 'user_banned'].includes(code ?? '');
}

export function OpsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const { arabic, label } = useOpsLanguage();
  const [access, setAccess] = useState<Access | null>(null);
  const [retry, setRetry] = useState(0);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const menuOpen = menuPath !== null && menuPath === pathname;
  const chromeless = isChromelessRoute(pathname);

  useEffect(() => {
    setAccess(null);
    if (chromeless) return;
    const supabase = createSupabaseBrowserClient();
    let active = true;
    let generation = 0;
    let busy = false;
    let leaving = false;
    let currentActor: string | undefined;
    let autoAttempts = 0;
    let lastAuto = -Infinity;
    let authTimer: ReturnType<typeof setTimeout> | undefined;
    let readTimer: ReturnType<typeof setTimeout> | undefined;
    let recheckTimer: ReturnType<typeof setTimeout> | undefined;

    // The check resumes by itself. Without it the sections menu stays hidden until someone presses.
    function stall() {
      setAccess({ path: pathname, state: 'retry' });
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(() => { void verify(); }, 15_000);
    }

    async function leave(path: '/login' | '/security', clearLocal = false) {
      leaving = true;
      setAccess({ path: pathname, state: 'redirecting' });
      try {
        if (clearLocal) await supabase.auth.signOut({ scope: 'local' });
      } finally {
        if (active) router.replace(path + reviewFragment(window.location.hash));
      }
    }

    async function verify() {
      if (!active || busy || leaving) return;
      busy = true;
      const attempt = ++generation;
      const current = () => active && attempt === generation && !leaving;
      clearTimeout(readTimer);
      clearTimeout(recheckTimer);
      const timeout = setTimeout(() => {
        if (!current()) return;
        // Let the operator retry a stalled read, and discard its eventual response.
        generation++;
        busy = false;
        stall();
      }, 12_000);
      readTimer = timeout;
      try {
        const session = await supabase.auth.getSession();
        if (!current()) return;
        if (session.error) {
          if (invalidSession(session.error)) await leave('/login', true);
          else stall();
          return;
        }
        if (!session.data.session) { await leave('/login'); return; }
        currentActor = session.data.session.user.id;
        const [profile, assurance] = await Promise.all([
          supabase.from('users').select('role, display_name').eq('id', currentActor).maybeSingle(),
          supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        ]);
        if (!current()) return;
        if (invalidSession(assurance.error)) { await leave('/login', true); return; }
        if (profile.status === 401) {
          // An expired access token can still have a valid refresh session.
          const verified = await supabase.auth.getUser();
          if (!current()) return;
          if (invalidSession(verified.error)) { await leave('/login', true); return; }
          if (verified.error?.code === 'bad_jwt') {
            const refreshed = await supabase.auth.refreshSession();
            if (!current()) return;
            if (invalidSession(refreshed.error) || (!refreshed.error && !refreshed.data.session)) {
              await leave('/login', true);
              return;
            }
          }
        }
        const staff = resolveOpsAccess(profile);
        if (staff.state === 'unauthorized') { setAccess({ path: pathname, state: 'denied' }); return; }
        if (staff.state === 'error' || assurance.error) { stall(); return; }
        const gate = mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: staff.role === 'admin' });
        if (gate === 'indeterminate') { stall(); return; }
        const redirect = mfaRouteRedirect(pathname, staff.role, gate);
        if (redirect) { await leave(redirect, redirect === '/login'); return; }
        let permissions: 'offline' | 'verify' | string[] = 'offline';
        if (gate !== 'enrollment_required') {
          try {
            const { data, error } = await supabase.rpc('my_ops_access');
            if (!error && data?.role === staff.role && Array.isArray(data.capabilities)) {
              permissions = data.mfa_satisfied === true ? data.capabilities : 'verify';
            }
          } catch { /* A transport failure must not be mistaken for a denial. */ }
          if (!current()) return;
        }
        autoAttempts = 0;
        setAccess(gate === 'enrollment_required' ? null : { path: pathname, state: 'allowed', role: staff.role, name: staff.displayName, id: session.data.session.user.id, permissions });
      } catch (error) {
        if (!current()) return;
        if (invalidSession(error)) await leave('/login', true);
        else stall();
      } finally {
        clearTimeout(timeout);
        if (attempt === generation) busy = false;
      }
    }

    function onResume() {
      if (document.visibilityState !== 'visible' || !navigator.onLine || busy || leaving || autoAttempts >= 3) return;
      const now = performance.now();
      if (now - lastAuto < 3000) return;
      lastAuto = now;
      autoAttempts++;
      void verify();
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active || leaving) return;
      if (event === 'SIGNED_OUT') {
        generation++;
        void leave('/login');
      } else if (event === 'SIGNED_IN' && session?.user.id && currentActor && session.user.id !== currentActor) {
        // Ignore an old profile response even if it finishes after the account switches.
        generation++;
        busy = false;
        currentActor = session.user.id;
        setAccess(null);
        clearTimeout(authTimer);
        authTimer = setTimeout(() => { void verify(); }, 0);
      }
    });
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onResume);
    void verify();
    return () => {
      active = false;
      clearTimeout(authTimer);
      clearTimeout(readTimer);
      clearTimeout(recheckTimer);
      subscription.unsubscribe();
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [chromeless, pathname, router, retry]);

  const current = !chromeless && access?.path === pathname ? access : null;
  const role = current?.state === 'allowed' ? current.role : null;
  const name = current?.state === 'allowed' ? current.name : '';
  const permissions = current?.state === 'allowed' ? current.permissions : [];
  const canDispatch = Array.isArray(permissions) && permissions.includes('dispatch_orders');
  const canReport = canDispatch || (Array.isArray(permissions) && permissions.includes('view_analytics'));
  const items = visibleNavItems(role).filter(item => item.href !== '/delivery-operations' || canReport);
  const showNav = items.length > 0;
  const active = activeNavHref(pathname ?? '');

  const signOut = async () => {
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    router.replace('/login');
    router.refresh();
  };

  const sections = NAV_GROUPS.map((group) => {
    const links = items.filter((item) => item.group === group);
    if (!links.length) return null;
    return (
      <div className="ops-nav-group" key={group}>
        <h2>{label(group, arNav[group])}</h2>
        <ul>
          {links.map((item) => (
            <li key={item.href}>
              <NavLink item={{ ...item, label: label(item.label, item.arabic || item.label) }} active={item.href === active} onNavigate={() => setMenuPath(null)} />
            </li>
          ))}
        </ul>
      </div>
    );
  });

  const account = (
    <div className="rail-account">
      <span className="account-initial" aria-hidden>{(name || role || 'O').trim().slice(0, 1).toUpperCase()}</span>
      <div className="min-w-0 flex-1">
        {name && <strong className="block truncate">{name}</strong>}
        <span className="capitalize">{arabic ? role === 'admin' ? 'مدير' : 'مسؤول توزيع' : role}</span>
      </div>
      <button type="button" onClick={signOut} aria-label={label('Sign out','تسجيل الخروج')} title={label('Sign out','تسجيل الخروج')}><Icon name="logout" size={18} /></button>
    </div>
  );

  return (
    <>
      {showNav && (
        <>
          <a className="skip-ops" href="#ops-content">{label('Skip to workspace','انتقل إلى مساحة العمل')}</a>
          <nav aria-label={label('Ops sections','أقسام العمليات')} dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="ops-rail">
            <OpsBrand />
            <div className="rail-sections">{sections}</div>
            {account}
          </nav>
          <div dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="ops-mobile">
            <div className="ops-mobile-bar">
              <OpsBrand />
              <button type="button" aria-expanded={menuOpen} aria-controls="ops-mobile-links"
                onClick={() => setMenuPath(menuOpen ? null : pathname)}>
                <Icon name={menuOpen ? 'x' : 'menu'} size={18} /> {label('Sections','الأقسام')}
              </button>
            </div>
            <nav id="ops-mobile-links" aria-label={label('Ops sections','أقسام العمليات')} hidden={!menuOpen}>
              {sections}
              {account}
            </nav>
          </div>
        </>
      )}
      {current?.state === 'retry' && (
        <div role="alert" dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="flex flex-wrap items-center gap-3 border-b bg-white px-4 py-3 text-sm">
          <p>{label('We couldn’t verify staff access. Your work is still open.', 'تعذّر التحقق من صلاحياتك. ما زال عملك مفتوحًا.')}</p>
          <button type="button" onClick={() => setRetry(n => n + 1)} className="rounded border px-3 py-2 font-semibold">
            {label('Try again', 'إعادة المحاولة')}
          </button>
        </div>
      )}
      {current?.state === 'denied' && (
        <div role="alert" dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="p-5">
          <p>{label('This account has no access to operations.', 'لا يملك هذا الحساب صلاحية الوصول إلى لوحة العمليات.')}</p>
          <button type="button" onClick={signOut} className="mt-2 rounded border px-3 py-2">{label('Sign out', 'تسجيل الخروج')}</button>
        </div>
      )}
      <div id="ops-content" className={showNav ? 'ops-workspace' : undefined} tabIndex={showNav ? -1 : undefined}>
        {current?.state === 'allowed' && (
          permissions === 'offline' ? <div role="status" className="ops-permission">
            {label('Could not check access to shift tools.', 'تعذّر التحقق من صلاحيات أدوات الوردية.')}
            <button onClick={() => setRetry(n => n + 1)}>{label('Try again', 'إعادة المحاولة')}</button>
          </div> : permissions === 'verify' ? <div className="ops-permission">
            <Link href="/security/">{label('Verify your account to use shift tools', 'تحقّق من حسابك لاستخدام أدوات الوردية')}</Link>
          </div> : canDispatch ? <ShiftTools key={current.id} actor={current.id} admin={role === 'admin'} home={pathname === '/'} /> : null
        )}
        {current?.state !== 'denied' && current?.state !== 'redirecting' && children}
      </div>
    </>
  );
}

function OpsBrand() {
  const { label } = useOpsLanguage();
  return (
    <div className="ops-brand">
      <Image className="ops-wordmark" src="/ops/wordmark.svg" alt="Sharm Eats" width={154} height={35} unoptimized priority />
      <span>{label('Operations','العمليات')}</span>
    </div>
  );
}

function NavLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate: () => void }) {
  return (
    <Link href={item.href} aria-current={active ? 'page' : undefined} className="ops-nav-link" onClick={onNavigate}>
      <Icon name={item.icon} size={17} /><span>{item.label}</span>
      {active && <span className="nav-active-dot" aria-hidden />}
    </Link>
  );
}
