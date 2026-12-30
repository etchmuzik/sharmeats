// Dispatch creates password logins for riders, and for restaurant owners an
// admin has verified in person (onboard_restaurant). Remote owners still use
// the claim flow. No invitation is sent.
// The caller is checked before touching Auth and again in provision_driver.
// With "link": true the answer holds a one-time link secret and no password;
// the page behind it (partner-start) gives the login to its owner.
// Never log or cache issued passwords, and never delete a login on a timeout.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  classifyOnboardError,
  classifyRpcError,
  linkToken,
  ownerLoginEmail,
  parseLoginTarget,
  parseOnboard,
  parseRider,
  riderLoginEmail,
  temporaryPassword,
  tokenHash,
} from './logic.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function isEmailTaken(err: unknown): boolean {
  const e = err as { code?: string; status?: number; message?: string } | null;
  return e?.code === 'email_exists' || e?.status === 422 && /already/i.test(e?.message ?? '');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'missing_authorization' }, 401);
    const jwt = authHeader.slice('Bearer '.length);

    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser(jwt);
    if (userErr || !user) return json({ error: 'invalid_token' }, 401);

    // Admin with the authenticator code, decided by the database in the caller's context.
    const { error: gateErr } = await userClient.rpc('require_login_admin');
    if (gateErr) {
      const c = classifyRpcError(gateErr);
      return json({ error: c.status === 500 ? 'not_admin' : c.error }, 403);
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid_body' }, 400);
    }

    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Every login handed over goes through here: the database checks again that
    // it belongs to this driver or restaurant, ends older links and logs it.
    const handOver = async (kind: string, recordId: string, profileId: string | null, isNew: boolean, password: string | null) => {
      const token = password === null ? linkToken() : null;
      const { data, error } = await userClient.rpc('admin_begin_login', {
        p_kind: kind, p_record_id: recordId, p_profile_id: profileId,
        p_token_hash: token && await tokenHash(token), p_new: isNew,
      });
      return { error, profileId: data as string | null, secret: token ? { link_token: token } : { password } };
    };
    const wantsLink = body.link === true;
    // The service key may not read drivers or merchant_staff, so ask as the admin.
    const recordOf = async (kind: string, profileId: string) => {
      const { data, error } = await userClient.rpc('admin_login_status', { p_kind: kind });
      const row = (data as { record_id: string; profile_id: string }[] | null)?.find((r) => r.profile_id === profileId);
      return { recordId: row?.record_id ?? null, error };
    };

    if (body.action === 'create_rider') {
      const parsed = parseRider(body);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const rider = parsed.value;
      const email = riderLoginEmail(rider);
      const password = temporaryPassword();

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: rider.name },
      });
      if (createErr || !created?.user) {
        if (isEmailTaken(createErr)) return json({ error: 'account_exists', email }, 409);
        console.error('[admin-accounts] create rider login failed', { status: (createErr as { status?: number })?.status });
        return json({ error: 'failed' }, 500);
      }

      const { data: driverId, error: provErr } = await userClient.rpc('provision_driver', {
        p_profile_id: created.user.id,
        p_name: rider.name,
        p_phone: rider.phone,
        p_vehicle: rider.vehicle,
        p_plate: rider.plate,
      });
      if (provErr || !driverId) {
        // A response may be lost after COMMIT. A fresh read as the admin can
        // recover the receipt. Only definitive SQL rejections allow cleanup.
        const { recordId, error: readErr } = await recordOf('driver', created.user.id);
        if (recordId) {
          const { error, secret } = await handOver('driver', recordId, created.user.id, true, wantsLink ? null : password);
          return error ? json({ error: 'check_login' }, 503) : json({ email, ...secret, driver_id: recordId }, 200);
        }
        if (readErr || provErr?.code !== '23514') return json({ error: 'check_login' }, 503);
        const { error: cleanupErr } = await admin.auth.admin.deleteUser(created.user.id);
        if (cleanupErr) return json({ error: 'check_login' }, 503);
        const c = classifyRpcError(provErr);
        return json({ error: c.error }, c.status);
      }
      const { error, secret } = await handOver('driver', driverId, created.user.id, true, wantsLink ? null : password);
      return error ? json({ error: 'check_login' }, 503) : json({ email, ...secret, driver_id: driverId }, 200);
    }

    // A new login for someone who already has one: a link to send, or the
    // password itself for someone standing next to the admin. The old password
    // and every open session end either way.
    if (body.action === 'new_login' || body.action === 'reset_rider_password') {
      const target = parseLoginTarget(body.action === 'new_login' ? body : { kind: 'driver', record_id: body.driver_id });
      if (!target) return json({ error: 'not_eligible' }, 400);
      const password = temporaryPassword();
      const { error: beginErr, profileId, secret } = await handOver(target.kind, target.recordId, target.profileId, false, wantsLink ? null : password);
      if (beginErr || !profileId) {
        const c = classifyRpcError(beginErr);
        return json({ error: c.error }, c.status);
      }
      const { data: updated, error: updErr } = await admin.auth.admin.updateUserById(profileId, { password });
      if (updErr || !updated?.user) {
        // The old password still works, so the new link must not.
        await userClient.rpc('admin_cancel_login_link', { p_profile_id: profileId });
        return json({ error: 'failed' }, 500);
      }
      return json({ email: updated.user.email, ...secret }, 200);
    }

    if (body.action === 'onboard_restaurant') {
      const parsed = parseOnboard(body);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const o = parsed.value;
      const email = ownerLoginEmail(o.ownerPhone);
      const password = temporaryPassword();

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: o.ownerName },
      });
      if (createErr || !created?.user) {
        if (isEmailTaken(createErr)) return json({ error: 'account_exists', email }, 409);
        console.error('[admin-accounts] create owner login failed', { status: (createErr as { status?: number })?.status });
        return json({ error: 'failed' }, 500);
      }

      const { data: restaurantId, error: onboardErr } = await userClient.rpc('admin_onboard_restaurant_on_the_spot', {
        p_owner_profile_id: created.user.id,
        p_owner_role: o.ownerRole,
        p_proof_reference: o.proof,
        p_restaurant_id: o.restaurantId,
        p_name: o.name,
        p_phone: o.phone,
        p_zone: o.zone,
        p_lat: o.lat,
        p_lng: o.lng,
        p_address: o.address,
        p_payout_method: o.payout?.method ?? null,
        p_payout_holder: o.payout?.holder ?? null,
        p_payout_wallet: o.payout?.wallet ?? null,
        p_payout_bank_name: o.payout?.bankName ?? null,
        p_payout_iban: o.payout?.iban ?? null,
      });
      if (onboardErr || !restaurantId) {
        // Same rule as riders: a lost reply after COMMIT is recovered from a
        // fresh read; only a definitive SQL refusal deletes the new login.
        const { recordId, error: readErr } = await recordOf('restaurant', created.user.id);
        if (recordId) {
          const { error, secret } = await handOver('restaurant', recordId, created.user.id, true, wantsLink ? null : password);
          return error ? json({ error: 'check_login' }, 503) : json({ email, ...secret, restaurant_id: recordId, profile_id: created.user.id }, 200);
        }
        if (readErr || onboardErr?.code !== '23514') return json({ error: 'check_login' }, 503);
        const { error: cleanupErr } = await admin.auth.admin.deleteUser(created.user.id);
        if (cleanupErr) return json({ error: 'check_login' }, 503);
        const c = classifyOnboardError(onboardErr);
        return json({ error: c.error }, c.status);
      }
      const { error, secret } = await handOver('restaurant', restaurantId, created.user.id, true, wantsLink ? null : password);
      return error ? json({ error: 'check_login' }, 503) : json({ email, ...secret, restaurant_id: restaurantId, profile_id: created.user.id }, 200);
    }

    // Fail closed for cached dashboards that still expose the old action.
    if (body.action === 'link_restaurant_owner') return json({ error: 'claim_required' }, 409);

    return json({ error: 'unknown_action' }, 400);
  } catch {
    console.error('[admin-accounts] unexpected');
    return json({ error: 'internal_error' }, 500);
  }
});
