// Records a menu file that a restaurant just uploaded, or removes one.
//
// The file goes straight from the phone to the private menu-files bucket, where
// the storage policies decide who may add it. This function then reads its first
// bytes, deletes it if it is not really a photo or a PDF, and records it. Until
// then nobody but its sender can see it. Migration 326 holds every rule on who
// may do what; nothing here reads the menu itself.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { acceptMenuFile, fullSize, parseMenuRequest, refusal } from './logic.ts';

const BUCKET = 'menu-files';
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

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const authorization = req.headers.get('Authorization') ?? '';
    if (!authorization.startsWith('Bearer ')) return json({ error: 'missing_authorization' }, 401);
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const auth = { autoRefreshToken: false, persistSession: false };
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } }, auth });
    const { data: { user }, error: userError } = await caller.auth.getUser(authorization.slice('Bearer '.length));
    if (userError || !user) return json({ error: 'invalid_token' }, 401);

    const request = parseMenuRequest(await req.json().catch(() => null), user.id);
    if (!request) return json({ error: 'invalid_body' }, 400);
    const service = createClient(url, serviceKey, { auth });

    if (request.action === 'remove') {
      // Asked with the caller's own rights: the database says whether they may.
      const { data: path, error } = await caller.rpc('menu_file_to_remove', { p_id: request.id });
      if (error || typeof path !== 'string') {
        const no = refusal(error?.message);
        // Already gone is what they wanted.
        return no.error === 'not_found' ? json({ removed: true }) : json({ error: no.error }, no.status);
      }
      const { error: storageError } = await service.storage.from(BUCKET).remove([path]);
      if (storageError) return json({ error: 'failed' }, 500);
      const { error: forgetError } = await service.rpc('forget_menu_file', { p_id: request.id });
      return forgetError ? json({ error: 'failed' }, 500) : json({ removed: true });
    }

    const file = await fetch(`${url}/storage/v1/object/${BUCKET}/${request.path}`, {
      // 16 bytes name every type we take. Asking for more than a file holds can leave storage waiting.
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, Range: 'bytes=0-15' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!file.ok || !file.body) {
      await file.body?.cancel();
      // Storage answers 400 as well as 404 for a file that is not there.
      return file.status < 500 ? json({ error: 'not_found' }, 404) : json({ error: 'failed' }, 503);
    }
    const size = fullSize(file.headers.get('content-range'), file.headers.get('content-length'));
    // Only the start is needed, also when the whole file comes back.
    const reader = file.body.getReader();
    let head = new Uint8Array();
    while (head.length < 16) {
      const { value, done } = await reader.read();
      if (done) break;
      const next = new Uint8Array(head.length + value.length);
      next.set(head);
      next.set(value, head.length);
      head = next;
    }
    await reader.cancel();

    const kind = acceptMenuFile(head, request.path, file.headers.get('content-type') ?? '');
    if (!kind || !size) {
      await service.storage.from(BUCKET).remove([request.path]);
      return json({ error: 'unsupported_file' }, 422);
    }
    const { data: saved, error } = await service.rpc('record_menu_file', {
      p_actor: user.id, p_path: request.path, p_name: request.name, p_kind: kind, p_bytes: size,
    });
    if (error) {
      const no = refusal(error.message);
      // A definite no: don't keep a file nobody will ever see. On anything else the phone tries again.
      if (no.status < 500) await service.storage.from(BUCKET).remove([request.path]);
      return json({ error: no.error }, no.status);
    }
    // The same photo was already there under another path: keep the first one only.
    if (saved.path !== request.path) await service.storage.from(BUCKET).remove([request.path]);
    return json({ id: saved.id });
  } catch (error) {
    // Its kind only: a message could hold a path.
    console.error('[menu-files] unexpected', error instanceof Error ? error.name : 'unknown');
    return json({ error: 'internal_error' }, 500);
  }
});
