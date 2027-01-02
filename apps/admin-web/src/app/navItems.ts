import type { IconName } from './Icon';
import { menyoVisible } from '../lib/features';

/**
 * The ops dashboard's destinations, in one list.
 *
 * Before this existed there was no navigation at all: eleven screens reachable
 * only by typing a URL. What filled the gap was ad-hoc cross-links hand-wired
 * between whichever pages happened to feel related — /cash linked to
 * /driver-finance and /finance, /finance linked back to /driver-finance — so
 * whether you could reach a screen depended on which screen you were standing
 * on. /support, /scorecards, /campaigns and /founding-rates were linked from
 * nowhere.
 *
 * Roles are declared per destination and mirror the gate each page already
 * enforces for itself. This list does NOT grant anything: every page re-checks
 * the role on mount, and RLS is the real authority. It exists so the nav does
 * not advertise a door that will slam in the user's face — a dispatcher shown
 * "Finance" only learns it is off-limits after clicking.
 */
export type OpsRole = 'admin' | 'dispatcher';

export interface NavItem {
  href: string;
  label: string;
  arabic: string;
  icon: IconName;
  /** Roles that may open this page, matching the page's own on-mount gate. */
  roles: readonly OpsRole[];
  /** Grouping heading in the sidebar. */
  group: 'Operations' | 'Catalogue' | 'Money';
}

/**
 * Labels match what each page calls itself in its own header, so the nav and
 * the destination agree. Order within a group is roughly daily-use frequency.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: 'Dispatch', arabic: 'التوزيع', icon: 'queue', roles: ['admin', 'dispatcher'], group: 'Operations' },
  { href: '/purchase-desk', label: 'Purchase desk', arabic: 'مكتب المشتريات', icon: 'utensils', roles: ['admin'], group: 'Operations' },
  { href: '/delivery-operations', label: 'Delivery operations', arabic: 'عمليات التوصيل', icon: 'chart', roles: ['admin', 'dispatcher'], group: 'Operations' },
  { href: '/support', label: 'Support', arabic: 'الدعم', icon: 'headset', roles: ['admin'], group: 'Operations' },
  { href: '/partners', label: 'Partners', arabic: 'الشركاء', icon: 'users', roles: ['admin'], group: 'Operations' },
  { href: '/riders', label: 'Riders & logins', arabic: 'السائقون وحسابات الدخول', icon: 'users', roles: ['admin'], group: 'Operations' },
  { href: '/kyc', label: 'KYC', arabic: 'التحقق من الهوية', icon: 'verify', roles: ['admin'], group: 'Operations' },
  { href: '/onboard-now', label: 'Sign up a restaurant', arabic: 'تسجيل مطعم', icon: 'door', roles: ['admin'], group: 'Operations' },
  { href: '/onboarding', label: 'Onboarding', arabic: 'طلبات الانضمام', icon: 'door', roles: ['admin'], group: 'Operations' },
  { href: '/claims', label: 'Restaurant claims', arabic: 'طلبات إدارة المطاعم', icon: 'verify', roles: ['admin'], group: 'Operations' },
  { href: '/kitchen-providers', label: 'Cooks and chefs', arabic: 'الطهاة', icon: 'kitchen', roles: ['admin'], group: 'Operations' },
  { href: '/partner-inquiries', label: 'Partner inquiries', arabic: 'استفسارات الشركاء', icon: 'headset', roles: ['admin'], group: 'Operations' },
  { href: '/menu-files', label: 'Menu files', arabic: 'ملفات القائمة', icon: 'image', roles: ['admin'], group: 'Catalogue' },
  { href: '/menu', label: 'Menu', arabic: 'القائمة', icon: 'book', roles: ['admin'], group: 'Catalogue' },
  { href: '/campaigns', label: 'Campaigns', arabic: 'الحملات', icon: 'announce', roles: ['admin'], group: 'Catalogue' },
  { href: '/sponsored', label: 'Sponsored placements', arabic: 'الإعلانات المدفوعة', icon: 'star', roles: ['admin'], group: 'Catalogue' },
  { href: '/scorecards', label: 'Scorecards', arabic: 'بطاقات الأداء', icon: 'chart', roles: ['admin'], group: 'Catalogue' },
  { href: '/finance', label: 'Finance', arabic: 'الحسابات', icon: 'wallet', roles: ['admin'], group: 'Money' },
  { href: '/driver-finance', label: 'Driver payouts', arabic: 'مستحقات السائقين', icon: 'payout', roles: ['admin'], group: 'Money' },
  { href: '/cash', label: 'Cash', arabic: 'النقدية', icon: 'cash', roles: ['admin'], group: 'Money' },
  { href: '/founding-rates', label: 'Founding rates', arabic: 'نسب التأسيس', icon: 'rates', roles: ['admin'], group: 'Money' },
  // Integrations holds only Menyo, which is on hold: see lib/features.ts.
  ...(menyoVisible() ? [{ href: '/integrations', label: 'Integrations', arabic: 'التكاملات', icon: 'layers', roles: ['admin'], group: 'Operations' } as NavItem] : []),
  // Both roles: securing your own account is never something to withhold, and
  // the page only ever shows the signed-in user their own factors.
  { href: '/security', label: 'Security', arabic: 'الأمان', icon: 'lock', roles: ['admin', 'dispatcher'], group: 'Operations' },
];

/** Group order in the sidebar. Derived from NAV_ITEMS would lose the intended order. */
export const NAV_GROUPS = ['Operations', 'Catalogue', 'Money'] as const;

/**
 * Destinations this role may actually open.
 *
 * Fails CLOSED on an unrecognised role. `role` arrives from a `users.role`
 * column read in the browser and is typed `string | undefined` at every call
 * site, so it can genuinely be null, a role added later, or absent because the
 * lookup failed. Returning everything in that case would paint a full admin nav
 * for someone who cannot open any of it; returning nothing renders no sidebar,
 * which is what an unauthenticated visitor already sees.
 */
export function visibleNavItems(role: string | null | undefined): NavItem[] {
  if (role !== 'admin' && role !== 'dispatcher') return [];
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}

/**
 * Which nav entry a pathname belongs to.
 *
 * Longest match wins, so `/finance` does not claim `/driver-finance`, and `/`
 * only ever matches itself rather than prefixing every route in the app.
 */
export function activeNavHref(pathname: string): string | null {
  let best: string | null = null;
  for (const { href } of NAV_ITEMS) {
    const matches = href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
    if (matches && (best === null || href.length > best.length)) best = href;
  }
  return best;
}

/**
 * Routes that must never show the shell: nobody is signed in yet, and a
 * sidebar full of destinations that all bounce to /login is worse than none.
 */
export const CHROMELESS_ROUTES = ['/login', '/reset-password'] as const;

export function isChromelessRoute(pathname: string): boolean {
  return CHROMELESS_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}
