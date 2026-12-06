import { assertEquals } from 'jsr:@std/assert@1';
import { signatureHeader } from '../_shared/menyo/signature.ts';
import { handleMenyoInbound, type InboundDeps } from './handler.ts';

const SECRET = 'i'.repeat(48);
const NOW = 1765000000;
const LINK = 'clinkid0000000000000001';
const ORDER = '33333333-3333-4333-8333-333333333333';
const REQ = '9a1b2c3d-0000-4000-8000-000000000001';

async function request(body: Record<string, unknown>, opts: { secret?: string; ts?: number; requestHeader?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? NOW);
  return new Request('https://fn/menyo-inbound', {
    method: 'POST',
    headers: {
      'x-menyo-timestamp': ts,
      'x-menyo-signature': await signatureHeader(opts.secret ?? SECRET, ts, raw),
      'x-menyo-request-id': opts.requestHeader ?? String(body.requestId),
    },
    body: raw,
  });
}

function deps(rpcResult: { data: unknown; error: { message: string } | null } = { data: { result: 'applied', status: 'accepted' }, error: null }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const d: InboundDeps = {
    inboundSecrets: [SECRET],
    enabled: () => Promise.resolve(true),
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve(rpcResult);
    },
    nowSec: NOW,
  };
  return { d, calls };
}

const accept = { type: 'order.status', requestId: REQ, linkId: LINK, orderId: ORDER, status: 'accepted', note: null };

Deno.test('applies a signed kitchen step through the narrow RPC', async () => {
  const { d, calls } = deps();
  const res = await handleMenyoInbound(await request(accept), d);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, result: 'applied', status: 'accepted' });
  assertEquals(calls[0].fn, 'menyo_advance_order_status');
  assertEquals(calls[0].args.p_order_id, ORDER);
});

Deno.test('refuses forged, stale and unconfigured signatures before any RPC', async () => {
  const forged = deps();
  assertEquals((await handleMenyoInbound(await request(accept, { secret: 'x'.repeat(48) }), forged.d)).status, 401);
  const stale = deps();
  assertEquals((await handleMenyoInbound(await request(accept, { ts: NOW - 301 }), stale.d)).status, 401);
  const none = deps();
  none.d.inboundSecrets = [];
  assertEquals((await handleMenyoInbound(await request(accept), none.d)).status, 503);
  assertEquals(forged.calls.length + stale.calls.length + none.calls.length, 0);
});

Deno.test('rejects courier steps, bad ids and a request id that differs from the header', async () => {
  const { d, calls } = deps();
  assertEquals((await handleMenyoInbound(await request({ ...accept, status: 'delivered' }), d)).status, 422);
  assertEquals((await handleMenyoInbound(await request({ ...accept, orderId: 'nope' }), d)).status, 422);
  assertEquals((await handleMenyoInbound(await request(accept, { requestHeader: '9a1b2c3d-0000-4000-8000-000000000099' }), d)).status, 422);
  assertEquals(calls.length, 0);
});

Deno.test('maps database refusals to contract codes Menyo understands', async () => {
  const conflict = deps({ data: null, error: { message: 'ILLEGAL_TRANSITION: ready -> accepted' } });
  const res = await handleMenyoInbound(await request(accept), conflict.d);
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error.code, 'ILLEGAL_TRANSITION');
  const unknown = deps({ data: null, error: { message: 'relation does not exist' } });
  const res2 = await handleMenyoInbound(await request(accept), unknown.d);
  assertEquals(res2.status, 500);
  assertEquals((await res2.json()).error.message, 'Could not apply the update'); // no DB internals leak
});

Deno.test('applies link updates and answers 404 for an unknown link', async () => {
  const update = { type: 'link.updated', requestId: REQ, linkId: LINK, merchantId: '11111111-1111-4111-8111-111111111111', status: 'paused', ordersEnabled: true, menuSharingEnabled: false };
  const ok = deps({ data: true, error: null });
  assertEquals((await handleMenyoInbound(await request(update), ok.d)).status, 200);
  assertEquals(ok.calls[0].args.p_menu_sharing_enabled, false);
  const missing = deps({ data: false, error: null });
  assertEquals((await handleMenyoInbound(await request(update), missing.d)).status, 404);
});

Deno.test('honours the kill switch', async () => {
  const { d } = deps();
  d.enabled = () => Promise.resolve(false);
  assertEquals((await handleMenyoInbound(await request(accept), d)).status, 503);
});
