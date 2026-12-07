// Supabase Edge Function — Menyo outbox drain + scheduled menu sync.
// Deploy: supabase functions deploy menyo-dispatch --no-verify-jwt
// Secrets: PUSH_INTERNAL_SECRET (existing), MENYO_BASE_URL, MENYO_WEBHOOK_SECRET,
//          MENYO_API_KEY (auto-sync only).
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { menyoEnv } from '../_shared/menyo/env.ts';
import { fail, json } from '../_shared/menyo/http.ts';
import { MenyoClient } from '../_shared/menyo/client.ts';
import { runMenuSync } from '../_shared/menyo/sync.ts';
import { drainOutbox } from './handler.ts';

Deno.serve(async (req) => {
  const expected = Deno.env.get('PUSH_INTERNAL_SECRET');
  if (!expected) return fail(503, 'NOT_CONFIGURED', 'PUSH_INTERNAL_SECRET is not set');
  if (req.headers.get('x-internal-secret') !== expected) return fail(401, 'UNAUTHORIZED', 'unauthorized');

  let task = 'dispatch';
  try {
    const body = await req.json();
    if (body?.task === 'autosync') task = 'autosync';
  } catch {
    /* empty body = dispatch */
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: setting } = await admin.from('platform_settings').select('value').eq('key', 'menyo_integration_enabled').maybeSingle();
  if (setting?.value !== true) return json({ ok: true, skipped: 'disabled' });
  const env = menyoEnv();

  if (task === 'autosync') {
    const client = new MenyoClient(env);
    if (!client.configured) return fail(503, 'NOT_CONFIGURED', 'MENYO_BASE_URL / MENYO_API_KEY missing');
    const { data: links } = await admin
      .from('menyo_links')
      .select('restaurant_id')
      .eq('status', 'active')
      .eq('auto_sync', true)
      .eq('menu_sharing_enabled', true)
      .limit(100);
    const results: Record<string, string> = {};
    const started = Date.now();
    for (const link of links ?? []) {
      if (Date.now() - started > 45_000) break; // the next tick picks up the rest
      const outcome = await runMenuSync({ admin, client, restaurantId: link.restaurant_id, mode: 'apply', useEtag: true });
      results[link.restaurant_id] = outcome.ok ? (('unchanged' in outcome && outcome.unchanged) ? 'unchanged' : 'applied') : outcome.code;
    }
    return json({ ok: true, task, results });
  }

  // Leave rows pending (not dead) while unconfigured: they deliver once fixed.
  if (!env.baseUrl || !env.webhookSecret) return fail(503, 'NOT_CONFIGURED', 'MENYO_BASE_URL / MENYO_WEBHOOK_SECRET missing');
  const counts = await drainOutbox({
    baseUrl: env.baseUrl,
    webhookSecret: env.webhookSecret,
    claim: async (limit) => {
      const { data, error } = await admin.rpc('menyo_outbox_claim', { p_limit: limit });
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; payload: unknown; attempts: number }[];
    },
    complete: async (id, outcome, httpStatus, error) => {
      const { error: e } = await admin.rpc('menyo_outbox_complete', {
        p_id: id,
        p_outcome: outcome,
        p_http_status: httpStatus,
        p_error: error,
      });
      if (e) console.error('[menyo-dispatch] complete failed', id, e.message);
    },
  });
  return json({ ok: true, task, ...counts });
});
