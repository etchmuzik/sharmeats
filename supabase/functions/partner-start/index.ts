// Gives a driver or a restaurant owner their login from the private link an
// admin sent (sharmeats.com/start). Deploy with --no-verify-jwt: the person has
// no account session yet, and the secret in the link is the only key.
//
// Nothing happens until the person presses the button on that page. Even then
// nothing changes: the database set the password when the admin made the link,
// and works it out again here. So a slow, repeated or second opening shows the
// same password, or that the link has ended.
// Never log the secret, the login or the password.

import { createClient } from 'jsr:@supabase/supabase-js@2';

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

/** The database never sees the secret itself. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  try {
    const body = await req.json().catch(() => null) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token : '';
    // Used, cancelled, expired and made-up links all get the same answer.
    if (!/^[0-9a-f]{40}$/.test(token)) return json({ error: 'link_ended' }, 410);

    const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await service.rpc('open_login_link', { p_proof: await sha256(token) });
    if (error) return json({ error: 'failed' }, 503);
    const login = data?.[0] as { kind: string; display_name: string; login: string; password: string } | undefined;
    if (!login) return json({ error: 'link_ended' }, 410);
    return json({ kind: login.kind, name: login.display_name, login: login.login, password: login.password }, 200);
  } catch {
    console.error('[partner-start] unexpected');
    return json({ error: 'failed' }, 500);
  }
});
