'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from './Icon';
import { usePathname, useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import {
  NAV_GROUPS,
  activeNavHref,
  isChromelessRoute,
  visibleNavItems,
  type NavItem,
} from './navItems';

/**
 * Persistent navigation for the ops dashboard, plus the offset its own sidebar
 * requires.
 *
 * Nav and offset are ONE component on purpose. Rendering the nav in the layout
 * and the `lg:pl-56` on a sibling wrapper looked tidier and was wrong: the two
 * can disagree. On /login the nav correctly renders nothing while the padding
 * still applies, which shoves the centred sign-in card 14rem to the right on
 * any large screen. Deciding both from the same state makes that impossible.
 *
 * The shell lives in the root layout so it survives navigation, and resolves
 * its own session + role rather than being handed them. That repeats one `users`
 * lookup each page already does, which is the right trade: the alternative is
 * threading auth state from eleven independently-gated client pages up into a
 * layout that renders above all of them.
 *
 * It renders NOTHING until the role is known. A nav that appears and then
 * rearranges — or shows admin destinations for a second before settling to a
 * dispatcher's three — is a worse first frame than no nav at all.
 */
export function OpsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [role, setRole] = useState<string | null | undefined>(undefined);
  const [name, setName] = useState<string>('');

  const [menuPath, setMenuPath] = useState<string | null>(null);
  const menuOpen = menuPath !== null && menuPath === pathname;
  const chromeless = isChromelessRoute(pathname ?? '');

  useEffect(() => {
    // Skip the lookup entirely on /login — an unauthenticated visitor should not
    // trigger a users select that is guaranteed to return nothing.
    if (chromeless) {
      setRole(null);
      return;
    }
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;

    (async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        if (!cancelled) setRole(null);
        return;
      }
      const [{ data: me, error: roleError }, { data: aal, error: aalError }] = await Promise.all([
        supabase
          .from('users')
          .select('role, display_name')
          .eq('id', session.user.id)
          .single(),
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (cancelled) return;
      if (roleError || aalError || !me?.role) {
        setRole(null);
        await supabase.auth.signOut();
        if (!cancelled) router.replace('/login');
        return;
      }

      const resolvedRole = me.role as string;
      const gate = mfaGate(aal?.currentLevel, aal?.nextLevel, {
        enrollmentRequired: resolvedRole === 'admin',
      });
      const redirect = mfaRouteRedirect(pathname ?? '', resolvedRole, gate);
      if (redirect) {
        setRole(null);
        // A session that owes a challenge must not linger at aal1. Enrollment
        // is different: keep that session so /security can create the factor.
        if (redirect === '/login') await supabase.auth.signOut();
        if (!cancelled) router.replace(redirect);
        return;
      }

      // A failed lookup leaves role null, and visibleNavItems fails closed on
      // it — no sidebar rather than a speculative one.
      // During mandatory enrollment the /security page remains usable, but the
      // shell exposes no privileged navigation until the session reaches aal2.
      setRole(gate === 'enrollment_required' ? null : resolvedRole);
      setName((me?.display_name as string | undefined) ?? '');
    })();

    return () => {
      cancelled = true;
    };
  }, [chromeless, pathname, router]);

  const items = visibleNavItems(role);
  const showNav = !chromeless && role !== undefined && items.length > 0;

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
        <h2>{group}</h2>
        <ul>
          {links.map((item) => (
            <li key={item.href}>
              <NavLink item={item} active={item.href === active} onNavigate={() => setMenuPath(null)} />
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
        <span className="capitalize">{role}</span>
      </div>
      <button type="button" onClick={signOut} aria-label="Sign out" title="Sign out"><Icon name="logout" size={18} /></button>
    </div>
  );

  return (
    <>
      {showNav && (
        <>
          <a className="skip-ops" href="#ops-content">Skip to workspace</a>
          <nav aria-label="Ops sections" className="ops-rail">
            <OpsBrand />
            <div className="rail-sections">{sections}</div>
            {account}
          </nav>
          <div className="ops-mobile">
            <div className="ops-mobile-bar">
              <OpsBrand />
              <button type="button" aria-expanded={menuOpen} aria-controls="ops-mobile-links"
                onClick={() => setMenuPath(menuOpen ? null : pathname)}>
                <Icon name={menuOpen ? 'x' : 'menu'} size={18} /> Sections
              </button>
            </div>
            <nav id="ops-mobile-links" aria-label="Ops sections" hidden={!menuOpen}>
              {sections}
              {account}
            </nav>
          </div>
        </>
      )}
      <div id="ops-content" className={showNav ? 'ops-workspace' : undefined} tabIndex={showNav ? -1 : undefined}>
        {children}
      </div>
    </>
  );
}

function OpsBrand() {
  return (
    <div className="ops-brand">
      <Image className="ops-wordmark" src="/ops/wordmark.svg" alt="Sharm Eats" width={154} height={35} unoptimized priority />
      <span>Operations</span>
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
