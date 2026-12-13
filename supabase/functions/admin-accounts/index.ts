// Dispatch creates password logins for riders only. Restaurant owners must
// complete the independent proof-of-ownership flow. No invitation is sent.
// The caller is checked before touching Auth and again in provision_driver.
// Never log or cache issued passwords, and never delete a login on a timeout.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  classifyRpcError,
  parseRider,
  riderLoginEmail,
  temporaryPassword,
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

    // Admin + second factor, decided by the database in the caller's context.
    const { error: gateErr } = await userClient.rpc('require_partner_admin');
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
        // A response may be lost after COMMIT. A fresh primary read can
        // recover the receipt. Only definitive SQL rejections allow cleanup.
        const { data: saved, error: readErr } = await admin.from('drivers')
          .select('id, phone').eq('profile_id', created.user.id).maybeSingle();
        if (saved?.phone === rider.phone && saved.id) {
          return json({ email, password, driver_id: saved.id }, 200);
        }
        if (readErr || saved || provErr?.code !== '23514') {
          return json({ error: 'check_login' }, 503);
        }
        const { error: cleanupErr } = await admin.auth.admin.deleteUser(created.user.id);
        if (cleanupErr) return json({ error: 'check_login' }, 503);
        const c = classifyRpcError(provErr);
        return json({ error: c.error }, c.status);
      }
      return json({ email, password, driver_id: driverId }, 200);
    }

    if (body.action === 'reset_rider_password') {
      const driverId = typeof body.driver_id === 'string' ? body.driver_id : '';
      const { data: driver } = await admin
        .from('drivers')
        .select('profile_id, is_active')
        .eq('id', driverId)
        .maybeSingle();
      if (!driver?.profile_id) return json({ error: 'rider_not_found' }, 404);
      // Only ever a rider's own login: never an admin's or a restaurant's.
      const { data: profile } = await admin
        .from('users')
        .select('role, is_blocked')
        .eq('id', driver.profile_id)
        .maybeSingle();
      if (profile?.role !== 'driver') return json({ error: 'not_a_rider_login' }, 409);

      if (!driver.is_active || profile.is_blocked !== false) return json({ error: 'not_eligible' }, 409);
      const { data: identity, error: lookupErr } = await admin.auth.admin.getUserById(driver.profile_id);
      if (lookupErr || !identity.user?.email_confirmed_at || identity.user.is_anonymous || !identity.user.email) {
        return json({ error: 'not_eligible' }, 409);
      }
      const password = temporaryPassword();
      const { data: updated, error: updErr } = await admin.auth.admin.updateUserById(driver.profile_id, { password });
      if (updErr || !updated?.user) return json({ error: 'failed' }, 500);
      return json({ email: updated.user.email, password }, 200);
    }

    // Fail closed for cached dashboards that still expose the old action.
    if (body.action === 'link_restaurant_owner') return json({ error: 'claim_required' }, 409);

    return json({ error: 'unknown_action' }, 400);
  } catch {
    console.error('[admin-accounts] unexpected');
    return json({ error: 'internal_error' }, 500);
  }
});
