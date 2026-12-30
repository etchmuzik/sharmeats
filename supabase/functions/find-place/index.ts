// Helps a restaurant put its pin on the map during sign-up.
//
// { link }: a short Google Maps link -> the full Google address it points to.
// A browser cannot follow it, because Google sends no CORS header.
//
// It stores nothing and picks nothing: apply_as_restaurant and
// set_restaurant_location check the point again.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { isGoogleLink, isShortMapLink } from './logic.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/** Follow Google's shortener only, reading headers and never a page. */
async function resolveLink(start: string): Promise<string | null> {
  let current = start;
  for (let hop = 0; hop < 3 && isShortMapLink(current); hop++) {
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
    await res.body?.cancel();
    const next = res.headers.get('location');
    if (!next) return null;
    current = new URL(next, current).href;
  }
  return isGoogleLink(current) ? current : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user } } = await client.auth.getUser(authHeader.replace(/^Bearer /, ''));
    // Guest shoppers carry a session too; only a real account signs up a restaurant.
    if (!user || user.is_anonymous) return json({ error: 'sign_in_required' }, 401);

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;

    const link = body?.link;
    if (typeof link !== 'string' || link.length > 500 || !isShortMapLink(link)) return json({ error: 'not_a_map_link' }, 400);
    const url = await resolveLink(link);
    return url ? json({ url }) : json({ error: 'link_not_found' }, 404);
  } catch (error) {
    console.error('[find-place] failed', { name: (error as Error)?.name });
    return json({ error: 'unavailable' }, 502);
  }
});
