// Supabase Edge Function — signed kitchen steps and link updates from Menyo.
// Deploy: supabase functions deploy menyo-inbound --no-verify-jwt
// Secrets: MENYO_INBOUND_SECRET (= Menyo's MENYO_SHARMEATS_SIGNING_SECRET),
//          optional MENYO_INBOUND_SECRET_PREVIOUS during a rotation.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { menyoEnv } from '../_shared/menyo/env.ts';
import { handleMenyoInbound } from './handler.ts';

Deno.serve((req) => {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return handleMenyoInbound(req, {
    inboundSecrets: menyoEnv().inboundSecrets,
    enabled: async () => {
      const { data } = await admin.from('platform_settings').select('value').eq('key', 'menyo_integration_enabled').maybeSingle();
      return data?.value === true;
    },
    rpc: async (fn, args) => {
      const { data, error } = await admin.rpc(fn, args);
      return { data, error: error ? { message: error.message } : null };
    },
  });
});
