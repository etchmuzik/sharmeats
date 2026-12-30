// Gives a driver or a restaurant owner their login from the private link an
// admin sent (sharmeats.com/start). Deploy with --no-verify-jwt: the person has
// no account session yet, and the secret in the link is the only key.
//
// Nothing happens until the person presses the button on that page, so a chat
// app's preview can't use the link up. Each press makes a new password, and the
// one before it ends, so nothing has to be stored or shown again.
// Never log the secret, the login or the password.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { linkToken, temporaryPassword, tokenHash } from '../admin-accounts/logic.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const TOKEN = new RegExp(`^[0-9a-f]{${linkToken().length}}$`);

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
    const body = await req.json().catch(() => null) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token : '';
    // Used, cancelled, expired and made-up links all get the same answer.
    if (!TOKEN.test(token)) return json({ error: 'link_ended' }, 410);

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await admin.rpc('open_login_link', { p_token_hash: await tokenHash(token) });
    if (error) return json({ error: 'failed' }, 503);
    const link = data?.[0] as { profile_id: string; kind: string; display_name: string; login: string } | undefined;
    if (!link) return json({ error: 'link_ended' }, 410);

    const password = temporaryPassword();
    const { data: updated, error: updErr } = await admin.auth.admin.updateUserById(link.profile_id, { password });
    if (updErr || !updated?.user) return json({ error: 'failed' }, 503);
    return json({ kind: link.kind, name: link.display_name, login: link.login, password }, 200);
  } catch {
    console.error('[partner-start] unexpected');
    return json({ error: 'failed' }, 500);
  }
});
