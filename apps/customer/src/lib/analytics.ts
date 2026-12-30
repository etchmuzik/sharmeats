/**
 * Analytics + crash reporting (PostHog + Sentry).
 *
 * Both are OPT-IN via env so mock-mode demos and local dev stay clean:
 *   EXPO_PUBLIC_SENTRY_DSN       — enables Sentry crash reporting
 *   EXPO_PUBLIC_POSTHOG_API_KEY  — enables PostHog product analytics
 *   EXPO_PUBLIC_POSTHOG_HOST     — optional, defaults to the EU cloud
 *
 * When a key is absent every call below is a silent no-op, so call sites never
 * need to guard. Keep event names snake_case and stable — they become the
 * analytics vocabulary.
 */
import * as Sentry from '@sentry/react-native';
import PostHog from 'posthog-react-native';
import { getReleaseInfo, releaseProperties } from './release';
import { notificationAttribution } from './notificationAttribution';

const SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN;
const POSTHOG_KEY = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
const POSTHOG_HOST = process.env.EXPO_PUBLIC_POSTHOG_HOST ?? 'https://eu.i.posthog.com';

let posthog: PostHog | null = null;
let initialized = false;

export function initAnalytics(): void {
  if (initialized) return;
  initialized = true;
  const release = getReleaseInfo();

  if (SENTRY_DSN) {
    Sentry.init({
      dsn: SENTRY_DSN,
      tracesSampleRate: 0.2,
      enableNativeFramesTracking: false,
      // Package 01 §3: a stack trace is far less useful when you cannot tell
      // WHICH build produced it. `dist` distinguishes two devices on the same
      // binary running different OTA JS.
      ...(release.version ? { release: `sharmeats-customer@${release.version}` } : {}),
      ...(release.buildNumber ? { dist: release.buildNumber } : {}),
    });
    Sentry.setContext('release', releaseProperties(release));
  }
  if (POSTHOG_KEY) {
    posthog = new PostHog(POSTHOG_KEY, { host: POSTHOG_HOST });
  }

  // [M4] Make the "silently disabled in prod" trap loud. Opt-in-by-env is the
  // right posture for mock/dev, but a *release* build with no DSN/key means we
  // ship blind — no crash reports, no analytics — and nothing surfaced that.
  // We can't hardcode secrets here, so instead we warn unmistakably whenever a
  // non-dev build boots without them. Set EXPO_PUBLIC_SENTRY_DSN and
  // EXPO_PUBLIC_POSTHOG_API_KEY in the EAS `production` profile (or as EAS
  // secrets) to light them up.
  const isRelease = !__DEV__;
  if (isRelease && (!SENTRY_DSN || !POSTHOG_KEY)) {
    const missing = [!SENTRY_DSN && 'EXPO_PUBLIC_SENTRY_DSN', !POSTHOG_KEY && 'EXPO_PUBLIC_POSTHOG_API_KEY']
      .filter(Boolean)
      .join(', ');
    console.warn(
      `[analytics] Release build booted WITHOUT ${missing}. ` +
        'Crash reporting / product analytics are DISABLED. Set these in the EAS production profile.',
    );
  }
}

export type AnalyticsEvent =
  | 'restaurant_viewed'
  | 'add_to_cart'
  | 'checkout_opened'
  | 'checkout_attempted'
  | 'customization_failed'
  | 'order_placed'
  | 'service_opened'
  | 'service_reel_played'
  | 'kitchen_request_sent'
  | 'order_cancelled'
  | 'promo_applied'
  | 'promo_rejected'
  | 'favorite_toggled'
  | 'reorder_tapped'
  | 'featured_tapped'
  | 'offer_tapped'
  | 'cross_sell_added'
  | 'push_permission'
  | 'search_performed'
  // Follow-my-order. No token, no order id, no URL — the token IS the secret
  // and an analytics pipeline is the last place it belongs.
  | 'order_share_created'
  | 'order_share_revoked'
  | 'referral_shared'
  | 'saved_order_created'
  // Search memory. Carries `kind` and lengths only — never the query text,
  // which is exactly the free-text this app refuses to send (a pharmacy search
  // is health information about the person who typed it).
  | 'search_recent_used'
  | 'search_recents_cleared'
  // --- Package 01 §4 canonical funnel ------------------------------------
  // Documented in docs/ANALYTICS-DICTIONARY.md. The funnel these complete is
  //   app_opened -> restaurant_viewed -> add_to_cart -> checkout_opened
  //   -> order_placed -> order_delivered -> reorder_tapped
  | 'app_opened'
  | 'notification_opened'
  | 'cart_restored'
  | 'reorder_prepared'
  | 'order_delivered'
  | 'review_prompt_shown'
  | 'review_prompt_result'
  // --- Package 02 §D server-backed cart -----------------------------------
  // `cart_restored` above is shared with the Package 01 funnel: a cross-device
  // restore IS a cart restore, and splitting it would double-count.
  | 'cart_synced'
  | 'cart_conflict_shown'
  | 'cart_conflict_resolved'
  | 'cart_restore_failed'
  | 'cart_abandoned_eligible'
  // --- Package 05 §E conversion funnel ------------------------------------
  // service_area_checked fires when the backend fee quote resolves for the
  // selected address (the servable-area decision the funnel actually gates on);
  // second_order fires with order_placed when the account already has >= 1
  // DELIVERED order — the retention marker, not mere reorder intent.
  | 'service_area_checked'
  | 'second_order';

export type AnalyticsProps = Record<string, string | number | boolean | null | undefined>;

/**
 * Property-name fragments that must never reach the analytics provider.
 *
 * Enforced HERE rather than trusted to call sites: one `track('x', {notes})`
 * written months from now by someone who never read the spec would otherwise
 * ship free-text — which for this product means a customer's hotel room number,
 * delivery instructions or support message. A structural guard holds without
 * anyone remembering it.
 *
 * Matching is substring-based on the lower-cased key, so `delivery_notes`,
 * `roomNumber` and `push_token` are all caught. In __DEV__ a violation is loud;
 * in production the key is dropped and the rest of the event still ships —
 * losing one property beats losing the funnel, and beats leaking PII.
 */
const BANNED_PROPERTY_FRAGMENTS = [
  'phone',
  'email',
  'address',
  'room',
  'note',
  'token',
  'password',
  'message',
  'support_text',
  'lat',
  'lng',
  'coordinate',
] as const;

export function isBannedProperty(key: string): boolean {
  const k = key.toLowerCase();
  return BANNED_PROPERTY_FRAGMENTS.some((f) => k.includes(f));
}

/**
 * Exact-key exemptions from the deny-list, for ids WE mint.
 *
 * The 'message' fragment exists to block message TEXT (support/chat bodies).
 * It also substring-matched `message_id` and `attributed_message_id` — the
 * push-attribution ids from Package 03 Slice F — silently dropping them from
 * every production event and defeating the client half of push→funnel
 * attribution. (The inline comment here used to claim "both ids are uuids we
 * minted, so they pass" — it was wrong, and no test covered those keys.)
 *
 * The exemption is deliberately NARROW: exact key match only (so
 * `support_message_id_note` still dies to the fragment scan), and the VALUE
 * must look like a minted token — the guard stays structural instead of
 * trusting a future call site not to put free text under an exempt key.
 */
const EXEMPT_ID_KEYS = ['message_id', 'attributed_message_id'] as const;
const MINTED_TOKEN_RE = /^[a-zA-Z0-9-]{1,64}$/;

export function isExemptAttributionId(key: string, value: unknown): boolean {
  return (
    (EXEMPT_ID_KEYS as readonly string[]).includes(key.toLowerCase())
    && typeof value === 'string'
    && MINTED_TOKEN_RE.test(value)
  );
}

/**
 * `__DEV__` is a React Native global and is genuinely absent under vitest and
 * in any non-RN context. Reading it bare threw a ReferenceError on the deny-list
 * path — i.e. the privacy guard itself could crash the caller. Resolve it
 * defensively instead.
 */
function isDev(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__;
}

/**
 * Context every event carries. Set once at startup and on locale/currency/auth
 * change, so call sites cannot forget it and analytics.ts need not import the
 * session store (which would be circular and untestable).
 */
export interface AnalyticsContext {
  locale?: string;
  currency?: string;
  /** 'anonymous' | 'signed_in' — never the phone or user id itself. */
  authState?: 'anonymous' | 'signed_in';
  /** Acquisition source when known (referral, hotel, qr, …). */
  source?: string;
}

let context: AnalyticsContext = {};

export function setAnalyticsContext(next: AnalyticsContext): void {
  context = { ...context, ...next };
}

/** Test seam. */
export function __resetAnalyticsContext(): void {
  context = {};
}

export function track(event: AnalyticsEvent, props?: AnalyticsProps): void {
  if (!posthog) return;
  posthog.capture(event, buildProperties(props));
}

/**
 * Merge order: release identity -> context -> call-site props, then strip.
 * Call-site props win on collision so a screen can override e.g. `source`,
 * but nothing can smuggle past the deny-list, which is applied last.
 */
export function buildProperties(props?: AnalyticsProps): Record<string, string | number | boolean | null> {
  const merged: Record<string, unknown> = {
    ...releaseProperties(),
    // [P03-F] Notification attribution, when a tap opened a window that is still
    // open. Merged BEFORE call-site props so a screen can override it, and before
    // the deny-list so it is subject to the same stripping as everything else.
    // Its `attributed_message_id` key survives only via the narrow
    // isExemptAttributionId exemption — see the note on EXEMPT_ID_KEYS for the
    // bug that motivated it.
    ...notificationAttribution(),
    ...(context.locale ? { locale: context.locale } : {}),
    ...(context.currency ? { display_currency: context.currency } : {}),
    ...(context.authState ? { auth_state: context.authState } : {}),
    ...(context.source ? { acquisition_source: context.source } : {}),
    ...(props ?? {}),
  };

  const clean: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(merged)) {
    // PostHog's property type rejects `undefined` — drop them.
    if (v === undefined) continue;
    if (isBannedProperty(k) && !isExemptAttributionId(k, v)) {
      if (isDev()) {
        console.warn(`[analytics] property "${k}" is not allowed and was dropped (PII deny-list).`);
      }
      continue;
    }
    clean[k] = v as string | number | boolean | null;
  }
  return clean;
}

/** Tie events + crashes to the signed-in user (anonymous ids stay device-scoped). */
export function identifyUser(userId: string): void {
  posthog?.identify(userId);
  if (SENTRY_DSN) Sentry.setUser({ id: userId });
}

export function resetAnalyticsUser(): void {
  posthog?.reset();
  if (SENTRY_DSN) Sentry.setUser(null);
}

/**
 * Sentry only understands Error instances. Hand it anything else and it stores
 * "Object captured as exception with keys: code, details, hint, message" — the
 * KEY NAMES, not the values — so the actual message is discarded and every
 * unrelated failure with that shape groups into a single issue.
 *
 * That shape is Supabase's PostgrestError, which is a plain object, not an
 * Error. Since every data call in this app goes through supabase-js, that was
 * most of what reached Sentry. Observed in production 2026-07-31: one issue,
 * no message, unrelated causes merged together.
 *
 * Telemetry is a third-party boundary, not an error console. A database error
 * can echo a value from a violated constraint (phone, address, notes), so raw
 * messages, stacks, `details`, and `hint` must not cross it. We keep only a
 * bounded error name/code for useful grouping.
 *
 * NOTE: four other surfaces have their own copy of captureError
 * (apps/{driver,restaurant}/src/lib/crash.ts, apps/{admin,merchant}-web/src/lib/sentry.ts).
 * They need the same privacy review before any raw backend payload is forwarded.
 */
export function normaliseError(error: unknown, where?: unknown): {
  error: Error;
  extra?: Record<string, unknown>;
} {
  const rec = error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : null;
  const code = safeErrorCode(rec?.code);
  const isPostgrestError = !!rec && 'details' in rec && 'hint' in rec;
  const name = isPostgrestError && code
    ? `PostgrestError ${code}`
    : error instanceof Error
      ? safeErrorName(error.name)
      : 'Error';

  // Our own step name and the HTTP status say what broke without a word of the
  // raw message: "signin.sendOtp failed (502)" instead of "Operation failed".
  const status = safeStatus(rec?.status);
  const step = typeof where === 'string' && SAFE_STEP.test(where) ? where : 'Operation';
  const normalised = new Error(`${step} failed${status ? ` (${status})` : ''}`);
  normalised.name = name;
  // Do not copy source.stack: its first line normally contains the raw message.
  // A fresh error gives Sentry the capture site without reproducing user input.
  const extra = { ...(code ? { code } : {}), ...(status ? { status } : {}) };
  return Object.keys(extra).length > 0 ? { error: normalised, extra } : { error: normalised };
}

const SAFE_ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_STEP = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*$/;
const SAFE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function safeErrorCode(value: unknown): string | null {
  return typeof value === 'string' && SAFE_ERROR_CODE.test(value) ? value : null;
}

function safeStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

function safeErrorName(value: unknown): string {
  return typeof value === 'string' && SAFE_ERROR_NAME.test(value) ? value : 'Error';
}

/** Context is curated at call sites, but keep future additions primitive + non-PII by default. */
function telemetryContext(context?: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(context ?? {})) {
    if (isBannedProperty(key) && !isExemptAttributionId(key, value)) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      clean[key] = value;
    }
  }
  return clean;
}

export function captureError(error: unknown, context?: Record<string, unknown>): void {
  const { error: normalised, extra } = normaliseError(error, context?.where);
  // Context wins on collision, but raw error payloads have already been reduced
  // to a safe code and context has the same PII boundary as product analytics.
  const merged = { ...extra, ...telemetryContext(context) };
  const hasExtra = Object.keys(merged).length > 0;

  if (SENTRY_DSN) {
    // Without this, every step whose bundle position looks alike is one problem.
    const fingerprint = [normalised.name, normalised.message, String(merged.code ?? '')];
    Sentry.captureException(normalised, hasExtra ? { extra: merged, fingerprint } : { fingerprint });
  } else if (isDev()) console.warn('[analytics] error (Sentry off):', normalised.message, merged);
}
