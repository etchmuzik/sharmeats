import { assertEquals } from 'jsr:@std/assert@1';
import { handleMerchant, type MerchantDeps } from './handler.ts';

const R = '11111111-1111-4111-8111-111111111111';
const FP = 'a'.repeat(64);

function deps(over: Partial<MerchantDeps> = {}, role: { admin?: boolean; staffRole?: string | null } = { staffRole: 'manager' }) {
  const calls: string[] = [];
  const syncs: { mode: string; expected?: string }[] = [];
  const link = { menyo_link_id: 'clinkid0000000000000001', menyo_place_name: 'Fares', menyo_place_currency: 'EGP', status: 'active', orders_enabled: true, menu_sharing_enabled: true, auto_sync: false, last_synced_at: null, last_sync_summary: null, last_sync_error: null, connected_at: '2026-12-06' };
  const d: MerchantDeps = {
    userId: () => Promise.resolve('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    access: () => Promise.resolve({ admin: role.admin ?? false, staffRole: role.staffRole ?? null }),
    enabled: () => Promise.resolve(true),
    restaurantName: () => Promise.resolve('Fares Grill'),
    link: () => Promise.resolve(link),
    rpc: (fn) => (calls.push(fn), Promise.resolve({ data: true, error: null })),
    menyo: {
      configured: true,
      claim: () => (calls.push('claim'), Promise.resolve({ ok: true as const, status: 201, etag: null, data: { linkId: 'clinkid0000000000000002', merchantId: R, status: 'active' as const, capabilities: { orders: true, menu: true }, place: { name: 'Fares', currency: 'EGP', logoUrl: null } } })),
      getLink: () => Promise.resolve({ ok: true as const, status: 200, etag: null, data: { linkId: 'x', merchantId: R, status: 'paused' as const, capabilities: { orders: false, menu: true } } }),
      deleteLink: () => (calls.push('delete'), Promise.resolve({ ok: true as const, status: 200, etag: null, data: { linkId: 'x', status: 'revoked' } })),
    },
    sync: (_r, mode, expected) => (syncs.push({ mode, expected }), Promise.resolve(mode === 'preview'
      ? { ok: true as const, mode: 'preview' as const, currency: 'EGP', rate: 1, warnings: [], placeName: 'Fares', fingerprint: FP, diff: { newSections: [], added: [], linked: [], priceChanged: [], renamed: [], availability: [], retired: [], unchanged: 3, total: 3 } }
      : { ok: true as const, mode: 'apply' as const, summary: {}, warnings: [] })),
    ...over,
  };
  return { d, calls, syncs };
}

const post = (body: unknown, auth = 'Bearer jwt') =>
  new Request('https://fn/menyo-merchant', { method: 'POST', headers: { authorization: auth }, body: JSON.stringify(body) });

Deno.test('a manager connects with a code; the link is recorded', async () => {
  const { d, calls } = deps();
  const res = await handleMerchant(post({ action: 'connect', restaurantId: R, code: 'MENYO-7KQ4-X9PD' }), d);
  assertEquals(res.status, 200);
  assertEquals(calls, ['claim', 'menyo_link_upsert']);
});

Deno.test('a failed local save undoes the Menyo link', async () => {
  const { d, calls } = deps({ rpc: (fn) => (calls.push(fn), Promise.resolve({ data: null, error: { message: 'boom' } })) });
  assertEquals((await handleMerchant(post({ action: 'connect', restaurantId: R, code: 'MENYO-7KQ4-X9PD' }), d)).status, 500);
  assertEquals(calls.includes('delete'), true);
});

Deno.test('kitchen staff can preview but not connect, apply or disconnect', async () => {
  const { d } = deps({}, { staffRole: 'staff' });
  assertEquals((await handleMerchant(post({ action: 'preview', restaurantId: R }), d)).status, 200);
  for (const action of ['connect', 'apply', 'disconnect']) {
    assertEquals((await handleMerchant(post({ action, restaurantId: R, code: 'MENYO-7KQ4-X9PD' }), d)).status, 403);
  }
});

Deno.test('strangers and signed-out callers get nothing', async () => {
  const { d } = deps({}, { staffRole: null });
  assertEquals((await handleMerchant(post({ action: 'status', restaurantId: R }), d)).status, 403);
  const anon = deps({ userId: () => Promise.resolve(null) });
  assertEquals((await handleMerchant(post({ action: 'status', restaurantId: R }), anon.d)).status, 401);
  assertEquals((await handleMerchant(post({ action: 'status', restaurantId: R }, ''), anon.d)).status, 401);
});

Deno.test('admins can act on any restaurant', async () => {
  const { d } = deps({}, { admin: true, staffRole: null });
  assertEquals((await handleMerchant(post({ action: 'apply', restaurantId: R }), d)).status, 200);
});

Deno.test('the kill switch blocks every action except reading status and disconnecting', async () => {
  const { d, calls } = deps({ enabled: () => Promise.resolve(false) });
  assertEquals((await handleMerchant(post({ action: 'status', restaurantId: R }), d)).status, 200);
  assertEquals((await handleMerchant(post({ action: 'preview', restaurantId: R }), d)).status, 503);
  assertEquals((await handleMerchant(post({ action: 'apply', restaurantId: R, fingerprint: FP }), d)).status, 503);
  assertEquals((await handleMerchant(post({ action: 'disconnect', restaurantId: R }), d)).status, 200);
  assertEquals(calls, ['delete', 'menyo_link_apply_update']);
});

Deno.test('disconnect still ends the local link when Menyo is not configured', async () => {
  const { d, calls } = deps();
  d.menyo = {
    ...d.menyo,
    configured: false,
    deleteLink: () => Promise.resolve({ ok: false as const, status: 503, code: 'MENYO_NOT_CONFIGURED', message: 'x' }),
  };
  const res = await handleMerchant(post({ action: 'disconnect', restaurantId: R }), d);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).menyoNotified, false);
  assertEquals(calls, ['menyo_link_apply_update']);
});

Deno.test('a manager applies only the reviewed menu: the preview fingerprint is required and passed on', async () => {
  const { d, syncs } = deps();
  const preview = await (await handleMerchant(post({ action: 'preview', restaurantId: R }), d)).json();
  assertEquals(preview.fingerprint, FP);
  assertEquals((await handleMerchant(post({ action: 'apply', restaurantId: R }), d)).status, 422);
  assertEquals((await handleMerchant(post({ action: 'apply', restaurantId: R, fingerprint: 'not-a-hash' }), d)).status, 422);
  assertEquals((await handleMerchant(post({ action: 'apply', restaurantId: R, fingerprint: FP }), d)).status, 200);
  assertEquals(syncs.filter((s) => s.mode === 'apply'), [{ mode: 'apply', expected: FP }]);
});

Deno.test('a menu that changed after review is refused with 409 MENU_CHANGED', async () => {
  const { d } = deps({ sync: () => Promise.resolve({ ok: false as const, code: 'MENU_CHANGED', message: 'changed' }) });
  const res = await handleMerchant(post({ action: 'apply', restaurantId: R, fingerprint: FP }), d);
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error.code, 'MENU_CHANGED');
});

Deno.test('attach: only admins, and only a Menyo link that names this restaurant', async () => {
  const manager = deps();
  assertEquals((await handleMerchant(post({ action: 'attach', restaurantId: R, linkId: 'clinkid0000000000000009' }), manager.d)).status, 403);
  const admin = deps({}, { admin: true });
  admin.d.menyo = { ...admin.d.menyo, getLink: () => Promise.resolve({ ok: true as const, status: 200, etag: null, data: { linkId: 'clinkid0000000000000009', merchantId: R, status: 'active' as const, capabilities: { orders: true, menu: true }, place: { name: 'Fares', currency: 'EGP', logoUrl: null } } }) };
  assertEquals((await handleMerchant(post({ action: 'attach', restaurantId: R, linkId: 'clinkid0000000000000009' }), admin.d)).status, 200);
  assertEquals(admin.calls.includes('menyo_link_upsert'), true);
  const other = deps({}, { admin: true });
  other.d.menyo = { ...other.d.menyo, getLink: () => Promise.resolve({ ok: true as const, status: 200, etag: null, data: { linkId: 'clinkid0000000000000009', merchantId: '22222222-2222-4222-8222-222222222222', status: 'active' as const, capabilities: { orders: true, menu: true } } }) };
  assertEquals((await handleMerchant(post({ action: 'attach', restaurantId: R, linkId: 'clinkid0000000000000009' }), other.d)).status, 409);
  assertEquals(other.calls.includes('menyo_link_upsert'), false);
});

Deno.test('claim errors become friendly messages', async () => {
  const { d } = deps({
    menyo: { ...deps().d.menyo, claim: () => Promise.resolve({ ok: false as const, status: 404, code: 'CODE_INVALID', message: 'x' }) },
  });
  const res = await handleMerchant(post({ action: 'connect', restaurantId: R, code: 'MENYO-0000-0000' }), d);
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error.message.startsWith('That code is invalid'), true);
});

Deno.test('admin powers need a finished two-step sign-in', async () => {
  const { hasAdminAssurance } = await import('./handler.ts');
  assertEquals(hasAdminAssurance('aal2', 'aal2'), true);
  assertEquals(hasAdminAssurance('aal1', 'aal2'), false);
  assertEquals(hasAdminAssurance('aal1', 'aal1'), false);
  assertEquals(hasAdminAssurance(undefined, undefined), false);
});
