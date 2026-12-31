/**
 * Where a notification tap is allowed to send you (Package 03 Slice F).
 *
 * ================= WHY A PREFIX CHECK WAS NOT ENOUGH =================
 * The previous rule was `route.startsWith('/') && !route.startsWith('//')`. That
 * is a shape check, not an allow-list, and it accepts things it should not:
 *
 *   /../../admin              traversal
 *   /order/x?next=evil        query smuggled into the router
 *   /order/x#/../settings     fragment doing the same
 *   /signin                   a real screen, but sending someone there from a
 *                             push is a credential-prompt vector
 *   /delete-account           a real screen that should never be push-reachable
 *
 * Expo-router would no-op on most nonsense, but "mostly no-ops" is not a security
 * property, and the two real screens above ARE reachable. A push payload is
 * unsigned remote input; the set of destinations it may name has to be finite and
 * written down.
 *
 * ================= WHAT IS DELIBERATELY NOT ON THE LIST =================
 *   /signin, /otp        — a notification that opens a sign-in prompt is exactly
 *                          the shape of a credential-phishing flow.
 *   /delete-account      — destructive, and never something a push should start.
 *   /checkout            — takes money-adjacent action; a tap must not jump into a
 *                          payment flow with state the customer did not build.
 *   /onboarding          — resets first-run state.
 *   /address/*, /payment/* — pickers that mutate saved personal data.
 *
 * Everything on the list is a place it is safe to LAND: it shows information, or
 * it is a screen the customer reached by their own intent afterwards.
 */

/** UUID shape used by every id in this schema. Kept strict on purpose. */
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/**
 * The complete set of push-reachable destinations, as anchored patterns.
 *
 * Anchored (`^…$`) so nothing can be appended — `/support/../signin` cannot match
 * `^/support$`.
 */
const ALLOWED: readonly RegExp[] = [
  // Order-scoped: the reason most notifications exist.
  new RegExp(`^/order/${UUID}$`),
  new RegExp(`^/order/${UUID}/chat$`),
  new RegExp(`^/order/${UUID}/review$`),
  // A parcel the sender booked. The screen shows it only to its own sender.
  new RegExp(`^/courier/${UUID}$`),
  // Catalog: campaigns and back-in-stock point here.
  new RegExp(`^/item/${UUID}$`),
  new RegExp(`^/restaurant/${UUID}$`),
  // Fixed landing screens only. Never accept booking data or actions.
  /^\/kitchens\/provider$/,
  /^\/kitchens\/bookings$/,
  // Informational screens, safe to land on.
  /^\/support$/,
  new RegExp(`^/support/case/${UUID}$`),
  /^\/saved$/,
  /^\/invite$/,
  /^\/help$/,
  /^\/settings$/,
  // Tabs. Written both ways because expo-router accepts the bare path while the
  // group form is what the file tree shows.
  /^\/(?:\(tabs\)\/)?home$/,
  /^\/(?:\(tabs\)\/)?orders$/,
  /^\/(?:\(tabs\)\/)?browse$/,
  /^\/\(tabs\)\/cart$/,
  /^\/(?:\(tabs\)\/)?rewards$/,
  /^\/(?:\(tabs\)\/)?profile$/,
  /^\/$/,
];

/**
 * Is this string a destination a notification may name?
 *
 * WHAT ACTUALLY CARRIES THE SECURITY HERE. The anchored ALLOWED patterns do almost
 * all of it: `^/support$` cannot match `/support?x=1`, `/support/../signin`, or
 * `/support` with a trailing control byte, because none of those ARE `/support`.
 * That was verified by deleting the query guard and the traversal guard
 * individually — all 63 tests still passed either way.
 *
 * The explicit guards below are therefore DEFENCE IN DEPTH, and they are kept for
 * two honest reasons rather than out of superstition:
 *   * they state the intent where a reader looks for it, so nobody later "fixes"
 *     an anchor into a loose prefix believing the guards will catch the difference;
 *   * a future pattern added with a loose tail (say `^/order/` without `$`) would
 *     silently accept a query or a traversal, and these lines stop that being a
 *     vulnerability the moment it is introduced.
 *
 * The load-bearing rule is: a route must EQUAL something on the list.
 */
export function isAllowedRoute(route: string): boolean {
  if (typeof route !== 'string' || route.length === 0 || route.length > 200) return false;
  // Protocol-relative (`//evil.com`) and scheme-bearing values are not in-app paths.
  if (!route.startsWith('/') || route.startsWith('//')) return false;
  // Query and fragment. DEFENCE IN DEPTH, not the load-bearing check: the anchored
  // patterns below already reject `/support?x=1` because `?x=1` cannot match
  // `^/support$` (verified by removing this line — all 63 tests still passed). It
  // stays because it states the intent explicitly and because a future pattern
  // added with a loose tail would otherwise silently accept a query.
  if (route.includes('?') || route.includes('#')) return false;
  // Traversal, encoded traversal, and backslash variants. Also defence in depth —
  // the anchors reject these too (verified) — but a traversal reaching the router
  // is severe enough to be worth naming explicitly.
  if (route.includes('..') || route.includes('\\')) return false;
  if (/%2e|%2f|%5c/i.test(route)) return false;
  // Whitespace or a C0/DEL control character in a path is never legitimate, and a
  // control char is the classic way to sneak past a naive string comparison.
  // The class is [\s\x00-\x1f\x7f] written with literal bytes.
  if (/[\s\x00-\x1f\x7f]/.test(route)) return false;
  return ALLOWED.some((re) => re.test(route));
}

/**
 * Map a notification payload to a route, or null if it names nowhere safe.
 *
 * Precedence is unchanged from the original implementation: an explicit `route`
 * wins, then the historical orderId-based fallback, so pushes queued by older
 * senders and notifications already sitting on devices keep working.
 *
 * The difference is that BOTH paths are now checked against the allow-list — the
 * derived route as well as the supplied one, because `orderId` is equally
 * untrusted and a malformed one would otherwise build `/order/<junk>`.
 */
export function routeForNotification(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  const event = typeof data.event === 'string' ? data.event : '';
  const orderId = typeof data.orderId === 'string' ? data.orderId : '';
  const route = typeof data.route === 'string' ? data.route : '';

  if (route && isAllowedRoute(route)) return route;

  // Historical fallback. Each candidate is validated the same way.
  if (event === 'support_reply') return isAllowedRoute('/support') ? '/support' : null;
  if (event === 'new_message' && orderId) {
    const candidate = `/order/${orderId}/chat`;
    return isAllowedRoute(candidate) ? candidate : null;
  }
  if (orderId) {
    const candidate = `/order/${orderId}`;
    return isAllowedRoute(candidate) ? candidate : null;
  }
  return null;
}

/**
 * First path segment, for analytics.
 *
 * `/order/<uuid>` becomes `order` — what funnel analysis needs, carrying no id.
 * Tab group syntax is unwrapped so `(tabs)/home` reports as `home`.
 */
export function routeDestination(route: string): string {
  const first = route.split('/').filter(Boolean)[0] ?? 'unknown';
  return first === '(tabs)' ? (route.split('/').filter(Boolean)[1] ?? 'unknown') : first;
}
