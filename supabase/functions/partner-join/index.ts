// Turns a confirmed phone number on sharmeats.com/join into a partner login: a
// driver, or a hidden restaurant, grocery or pharmacy. The person has just
// signed in with the WhatsApp code customers use, and that session is the only
// way in. The answer is a one-time link secret, never a password.
//
// The database decides everything: who may join, what waits for the team, and
// what the login belongs to. A lost reply is safe to send again.
// Never log the person, the login or the secret.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { joinRefusal, listedPlaces, temporaryPassword } from './logic.ts';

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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  try {
    const jwt = /^Bearer (.+)$/.exec(req.headers.get('Authorization') ?? '')?.[1];
    if (!jwt) return json({ error: 'phone_not_confirmed' }, 401);
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user }, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !user) return json({ error: 'phone_not_confirmed' }, 401);

    const body = await req.json().catch(() => null) as { kind?: unknown; details?: unknown } | null;
    if (typeof body?.kind !== 'string' || typeof body.details !== 'object' || body.details === null || JSON.stringify(body.details).length > 2000) {
      return json({ error: 'join_invalid' }, 400);
    }
    const refuse = (error: { code?: string; message?: string; details?: string }) => {
      const known = joinRefusal(error);
      if (!known) console.error('[partner-join] database', { code: error.code });
      return json({ error: known ?? 'failed', ...(known === 'maybe_listed' ? { places: listedPlaces(error.details) } : {}) }, known ? 409 : 503);
    };

    const begun = await admin.rpc('partner_join_begin', { p_asker: user.id, p_kind: body.kind, p_details: body.details });
    if (begun.error) return refuse(begun.error);
    const join = begun.data?.[0] as { join_id: string; login: string; display_name: string } | undefined;
    if (!join) return json({ error: 'failed' }, 503);

    // An earlier try may have made it already. partner_join_finish only accepts
    // a login that carries this join's id, which nobody but this function writes.
    const made = await admin.auth.admin.createUser({
      email: join.login,
      password: temporaryPassword(), // replaced below, never handed over
      email_confirm: true,
      app_metadata: { partner_join: join.join_id },
      user_metadata: { display_name: join.display_name },
    });
    if (made.error && made.error.code !== 'email_exists') {
      console.error('[partner-join] login', { status: made.error.status });
      return json({ error: 'failed' }, 503);
    }

    const finished = await admin.rpc('partner_join_finish', { p_asker: user.id, p_join: join.join_id });
    if (finished.error) return refuse(finished.error);
    const start = finished.data?.[0] as { kind: string; secret: string; waits: boolean } | undefined;
    if (!start) return json({ error: 'failed' }, 503);
    return json({ kind: start.kind, token: start.secret, waits: start.waits }, 200);
  } catch {
    console.error('[partner-join] unexpected');
    return json({ error: 'failed' }, 500);
  }
});
