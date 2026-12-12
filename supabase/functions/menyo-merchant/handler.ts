/**
 * Merchant and admin actions for the Menyo connection, called from
 * merchant-web and admin-web with the signed-in user's JWT.
 *
 *   status      link state (any staff of the restaurant, admin)
 *   connect     redeem a Menyo pairing code       (owner/manager, admin)
 *   disconnect  end the connection on both sides  (owner/manager, admin)
 *   refresh     re-read the venue's toggles        (any staff, admin)
 *   preview     what a menu sync would change      (any staff, admin)
 *   apply       run the menu sync                  (owner/manager, admin)
 *   attach      confirm a link a Menyo super admin created (SharmEats admin
 *               only): the Menyo link id is verified against Menyo's API and
 *               must name this restaurant, so neither side can link alone
 *
 * The caller's identity comes only from the verified JWT, never the body.
 * The Menyo API key never leaves this function.
 */
import { fail, json } from '../_shared/menyo/http.ts';
import { isLinkId, isUuid, type MenyoClient } from '../_shared/menyo/client.ts';
import { isFingerprint } from '../_shared/menyo/menu.ts';
import type { SyncOutcome } from '../_shared/menyo/sync.ts';

/** Admin powers need a session that finished two-step sign-in (aal2). */
export function hasAdminAssurance(currentLevel: string | null | undefined, nextLevel: string | null | undefined): boolean {
  return currentLevel === 'aal2' && nextLevel === 'aal2';
}

export type Action = 'status' | 'connect' | 'disconnect' | 'refresh' | 'preview' | 'apply' | 'attach';
const MANAGER_ACTIONS = new Set<Action>(['connect', 'disconnect', 'apply']);
const ACTIONS = new Set<Action>(['status', 'connect', 'disconnect', 'refresh', 'preview', 'apply', 'attach']);

export interface LinkRow {
  menyo_link_id: string;
  menyo_place_name: string | null;
  menyo_place_currency: string | null;
  status: string;
  orders_enabled: boolean;
  menu_sharing_enabled: boolean;
  auto_sync: boolean;
  last_synced_at: string | null;
  last_sync_summary: unknown;
  last_sync_error: string | null;
  connected_at: string;
}

export interface MerchantDeps {
  userId: (authorization: string) => Promise<string | null>;
  access: (userId: string, restaurantId: string) => Promise<{ admin: boolean; staffRole: string | null }>;
  enabled: () => Promise<boolean>;
  restaurantName: (restaurantId: string) => Promise<string | null>;
  link: (restaurantId: string) => Promise<LinkRow | null>;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  menyo: Pick<MenyoClient, 'claim' | 'getLink' | 'deleteLink' | 'configured'>;
  sync: (restaurantId: string, mode: 'preview' | 'apply', expectedFingerprint?: string) => Promise<SyncOutcome>;
}

const CLAIM_MESSAGES: Record<string, string> = {
  CODE_INVALID: 'That code is invalid, expired or already used. Ask the venue for a new code on Menyo.',
  MERCHANT_ALREADY_LINKED: 'This restaurant is already connected to another Menyo venue.',
  PLACE_ALREADY_LINKED: 'That Menyo venue is already connected to another SharmEats restaurant.',
  PLAN_NOT_ELIGIBLE: "The venue's Menyo plan doesn't include the SharmEats integration.",
  RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
};

export async function handleMerchant(req: Request, deps: MerchantDeps): Promise<Response> {
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'POST only');
  const authorization = req.headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return fail(401, 'UNAUTHENTICATED', 'Sign in first');
  const uid = await deps.userId(authorization);
  if (!uid) return fail(401, 'UNAUTHENTICATED', 'Sign in first');

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 4096) return fail(413, 'PAYLOAD_TOO_LARGE', 'Request too large');
    body = JSON.parse(raw || '{}');
  } catch {
    return fail(400, 'INVALID_JSON', 'Body is not JSON');
  }
  const action = body.action as Action;
  const restaurantId = body.restaurantId;
  if (!ACTIONS.has(action)) return fail(422, 'UNKNOWN_ACTION', 'Unknown action');
  if (!isUuid(restaurantId)) return fail(422, 'INVALID_RESTAURANT', 'restaurantId must be a UUID');

  const access = await deps.access(uid, restaurantId);
  const isManager = access.admin || access.staffRole === 'owner' || access.staffRole === 'manager';
  if (!access.admin && !access.staffRole) return fail(403, 'FORBIDDEN', 'You are not staff of this restaurant');
  if (MANAGER_ACTIONS.has(action) && !isManager) return fail(403, 'MANAGER_REQUIRED', 'Only an owner or manager can do this');
  if (action === 'attach' && !access.admin) return fail(403, 'ADMIN_REQUIRED', 'Only SharmEats admins can attach a Menyo link');

  const enabled = await deps.enabled();
  if (action === 'status') {
    return json({ ok: true, enabled, configured: deps.menyo.configured, link: await deps.link(restaurantId) });
  }
  // Leaving is always allowed: the local side is ours to end, even with the
  // kill switch off or Menyo unreachable (Menyo is told when it can be).
  if (action !== 'disconnect') {
    if (!enabled) return fail(503, 'INTEGRATION_DISABLED', 'The Menyo integration is switched off by SharmEats ops');
    if (!deps.menyo.configured) return fail(503, 'MENYO_NOT_CONFIGURED', 'The Menyo connection is not set up yet');
  }

  if (action === 'connect') {
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (code.length < 8 || code.length > 40) return fail(422, 'CODE_INVALID', CLAIM_MESSAGES.CODE_INVALID);
    const name = (await deps.restaurantName(restaurantId)) ?? 'SharmEats restaurant';
    const claimed = await deps.menyo.claim(code, restaurantId, name);
    if (!claimed.ok) {
      return fail(claimed.status === 429 ? 429 : claimed.status >= 500 ? 502 : 409, claimed.code, CLAIM_MESSAGES[claimed.code] ?? claimed.message);
    }
    const link = claimed.data;
    const { error } = await deps.rpc('menyo_link_upsert', {
      p_restaurant_id: restaurantId,
      p_menyo_link_id: link.linkId,
      p_place_name: link.place?.name ?? null,
      p_place_currency: link.place?.currency ?? null,
      p_orders_enabled: link.capabilities?.orders ?? true,
      p_menu_sharing_enabled: link.capabilities?.menu ?? true,
      p_actor: uid,
    });
    if (error) {
      // Menyo linked us but we couldn't record it: undo on Menyo so the two never disagree.
      await deps.menyo.deleteLink(link.linkId).catch(() => undefined);
      console.error('[menyo-merchant] link upsert failed', error.message);
      return fail(500, 'INTERNAL', 'Could not save the connection. Try again with a new code.');
    }
    return json({ ok: true, place: link.place ?? null, link: await deps.link(restaurantId) });
  }

  if (action === 'attach') {
    if (!isLinkId(body.linkId)) return fail(422, 'INVALID_LINK', 'Paste the link id shown in Menyo admin → SharmEats');
    const res = await deps.menyo.getLink(body.linkId);
    if (!res.ok) return fail(res.status === 404 ? 404 : 502, res.code, res.status === 404 ? 'Menyo has no such link' : res.message);
    if (res.data.merchantId !== restaurantId) {
      return fail(409, 'LINK_MERCHANT_MISMATCH', 'That Menyo link was created for a different SharmEats restaurant');
    }
    if (res.data.status === 'revoked') return fail(409, 'LINK_REVOKED', 'That Menyo link has been disconnected');
    const { error } = await deps.rpc('menyo_link_upsert', {
      p_restaurant_id: restaurantId,
      p_menyo_link_id: res.data.linkId,
      p_place_name: res.data.place?.name ?? null,
      p_place_currency: res.data.place?.currency ?? null,
      p_orders_enabled: res.data.capabilities?.orders ?? true,
      p_menu_sharing_enabled: res.data.capabilities?.menu ?? true,
      p_actor: uid,
    });
    if (error) return fail(500, 'INTERNAL', 'Could not save the connection');
    if (res.data.status === 'paused') {
      await deps.rpc('menyo_link_apply_update', { p_menyo_link_id: res.data.linkId, p_restaurant_id: restaurantId, p_status: 'paused' });
    }
    return json({ ok: true, link: await deps.link(restaurantId) });
  }

  const link = await deps.link(restaurantId);
  if (!link || link.status === 'revoked') return fail(409, 'MENYO_NOT_CONNECTED', 'This restaurant is not connected to Menyo');

  if (action === 'disconnect') {
    const res = await deps.menyo.deleteLink(link.menyo_link_id);
    // 404 means Menyo already forgot it; anything else non-OK is reported, but
    // SharmEats still stops sending: the local side is ours to end.
    const { error } = await deps.rpc('menyo_link_apply_update', {
      p_menyo_link_id: link.menyo_link_id,
      p_restaurant_id: restaurantId,
      p_status: 'revoked',
    });
    if (error) return fail(500, 'INTERNAL', 'Could not disconnect');
    return json({ ok: true, menyoNotified: res.ok || res.status === 404 });
  }

  if (action === 'refresh') {
    const res = await deps.menyo.getLink(link.menyo_link_id);
    if (!res.ok) {
      if (res.status === 404) {
        await deps.rpc('menyo_link_apply_update', { p_menyo_link_id: link.menyo_link_id, p_restaurant_id: restaurantId, p_status: 'revoked' });
        return json({ ok: true, link: await deps.link(restaurantId) });
      }
      return fail(502, res.code, res.message);
    }
    await deps.rpc('menyo_link_apply_update', {
      p_menyo_link_id: link.menyo_link_id,
      p_restaurant_id: restaurantId,
      p_status: res.data.status,
      p_orders_enabled: res.data.capabilities?.orders ?? null,
      p_menu_sharing_enabled: res.data.capabilities?.menu ?? null,
    });
    return json({ ok: true, link: await deps.link(restaurantId) });
  }

  let expected: string | undefined;
  if (action === 'apply') {
    if (body.fingerprint !== undefined && !isFingerprint(body.fingerprint)) {
      return fail(422, 'INVALID_FINGERPRINT', 'Open the review again and apply from there');
    }
    expected = body.fingerprint as string | undefined;
    // Merchants apply only what they reviewed; ops may sync directly.
    if (!expected && !access.admin) return fail(422, 'REVIEW_REQUIRED', 'Review the menu changes before applying them');
  }
  const outcome = await deps.sync(restaurantId, action === 'preview' ? 'preview' : 'apply', expected);
  if (!outcome.ok) return fail(outcome.code === 'SYNC_FAILED' ? 422 : 409, outcome.code, outcome.message);
  return json(outcome);
}
