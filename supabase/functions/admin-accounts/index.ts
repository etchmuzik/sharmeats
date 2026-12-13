// Supabase Edge Function — admin-accounts (ops dashboard → Riders & logins).
//
// Riders sign in to the rider app with an email and password, and a restaurant
// owner signs in to the merchant dashboard the same way. Neither had a way to
// get an account short of hand-written SQL. This function lets an ADMIN:
//   create_rider          — make a rider login and the driver record in one go
//   reset_rider_password  — give a rider a new temporary password
//   link_restaurant_owner — give an existing restaurant an owner login
//
// Order of trust:
//   1. The caller's JWT is verified, and require_admin() runs in the CALLER's
//      context, so the admin role and their second factor are checked by the
//      database before anything is created.
//   2. Only then does the service-role client touch Supabase Auth (creating or
//      updating the identity — Auth's job, never a definer RPC's).
//   3. The record that makes the account a rider or an owner is written by the
//      existing admin RPCs (provision_driver, admin_link_merchant_staff), again
//      in the caller's context. If that step fails, a login created in step 2
//      is deleted so no orphan account is left behind.
//
// The temporary password is returned once, to the admin, and never stored or
// logged here.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  classifyRpcError,
  parseOwner,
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
    headers: { ...CORS, 'Content-Type': 'application/json' },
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
    const { error: gateErr } = await userClient.rpc('require_admin');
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
      if (provErr) {
        await admin.auth.admin.deleteUser(created.user.id);
        const c = classifyRpcError(provErr);
        return json({ error: c.error }, c.status);
      }
      return json({ email, password, driver_id: driverId }, 200);
    }

    if (body.action === 'reset_rider_password') {
      const driverId = typeof body.driver_id === 'string' ? body.driver_id : '';
      const { data: driver } = await admin
        .from('drivers')
        .select('profile_id')
        .eq('id', driverId)
        .maybeSingle();
      if (!driver?.profile_id) return json({ error: 'rider_not_found' }, 404);
      // Only ever a rider's own login: never an admin's or a restaurant's.
      const { data: profile } = await admin
        .from('users')
        .select('role')
        .eq('id', driver.profile_id)
        .maybeSingle();
      if (profile?.role !== 'driver') return json({ error: 'not_a_rider_login' }, 409);

      const password = temporaryPassword();
      const { data: updated, error: updErr } = await admin.auth.admin.updateUserById(driver.profile_id, { password });
      if (updErr || !updated?.user) return json({ error: 'failed' }, 500);
      return json({ email: updated.user.email, password }, 200);
    }

    if (body.action === 'link_restaurant_owner') {
      const parsed = parseOwner(body);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const { email, restaurantId } = parsed.value;

      // An owner who already signed up keeps their own password.
      let password: string | null = temporaryPassword();
      let createdId: string | null = null;
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (created?.user) {
        createdId = created.user.id;
      } else if (isEmailTaken(createErr)) {
        password = null;
      } else {
        console.error('[admin-accounts] create owner login failed', { status: (createErr as { status?: number })?.status });
        return json({ error: 'failed' }, 500);
      }

      const { data: linked, error: linkErr } = await userClient.rpc('admin_link_merchant_staff', {
        p_email: email,
        p_restaurant_id: restaurantId,
        p_staff_role: 'owner',
      });
      if (linkErr) {
        if (createdId) await admin.auth.admin.deleteUser(createdId);
        const c = classifyRpcError(linkErr);
        return json({ error: c.error }, c.status);
      }
      const row = Array.isArray(linked) ? linked[0] : linked;
      return json({ email, password, restaurant_name: row?.restaurant_name ?? null }, 200);
    }

    return json({ error: 'unknown_action' }, 400);
  } catch (e) {
    console.error('[admin-accounts] unexpected', e instanceof Error ? e.message : 'error');
    return json({ error: 'internal_error' }, 500);
  }
});
