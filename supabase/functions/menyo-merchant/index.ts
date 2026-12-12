// Supabase Edge Function — Menyo connection actions for merchant-web/admin-web.
// Deploy: supabase functions deploy menyo-merchant   (JWT verified at the edge
// AND re-checked here). Secrets: MENYO_BASE_URL, MENYO_API_KEY.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { CORS } from '../_shared/menyo/http.ts';
import { menyoEnv } from '../_shared/menyo/env.ts';
import { MenyoClient } from '../_shared/menyo/client.ts';
import { runMenuSync } from '../_shared/menyo/sync.ts';
import { handleMerchant, hasAdminAssurance } from './handler.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const menyo = new MenyoClient(menyoEnv());
  // The verified token for this request, kept for the admin assurance check.
  let token: string | null = null;
  const res = await handleMerchant(req, {
    userId: async (authorization) => {
      const candidate = authorization.slice('Bearer '.length);
      const { data, error } = await admin.auth.getUser(candidate);
      if (error || !data.user) return null;
      token = candidate;
      return data.user.id;
    },
    access: async (userId, restaurantId) => {
      const [{ data: user }, { data: staff }] = await Promise.all([
        admin.from('users').select('role,is_blocked').eq('id', userId).maybeSingle(),
        admin.from('merchant_staff').select('staff_role').eq('profile_id', userId).eq('restaurant_id', restaurantId).maybeSingle(),
      ]);
      // A blocked account gets nothing. Admin powers here (attach, apply
      // without review, any restaurant) need two-step sign-in, the same rule
      // paymob-refund and the database admin checks use; fail closed if the
      // assurance level can't be read.
      if (!user || user.is_blocked) return { admin: false, staffRole: null };
      let isAdmin = false;
      if (user.role === 'admin' && token) {
        const { data: aal, error: aalError } = await admin.auth.mfa.getAuthenticatorAssuranceLevel(token);
        isAdmin = !aalError && hasAdminAssurance(aal?.currentLevel, aal?.nextLevel);
      }
      return { admin: isAdmin, staffRole: staff?.staff_role ?? null };
    },
    enabled: async () => {
      const { data } = await admin.from('platform_settings').select('value').eq('key', 'menyo_integration_enabled').maybeSingle();
      return data?.value === true;
    },
    restaurantName: async (id) => {
      const { data } = await admin.from('restaurants').select('name').eq('id', id).maybeSingle();
      return data?.name ?? null;
    },
    link: async (restaurantId) => {
      const { data } = await admin
        .from('menyo_links')
        .select('menyo_link_id, menyo_place_name, menyo_place_currency, status, orders_enabled, menu_sharing_enabled, auto_sync, last_synced_at, last_sync_summary, last_sync_error, connected_at')
        .eq('restaurant_id', restaurantId)
        .maybeSingle();
      return data ?? null;
    },
    rpc: async (fn, args) => {
      const { data, error } = await admin.rpc(fn, args);
      return { data, error: error ? { message: error.message } : null };
    },
    menyo,
    sync: (restaurantId, mode, expectedFingerprint) => runMenuSync({ admin, client: menyo, restaurantId, mode, expectedFingerprint }),
  });
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
});
