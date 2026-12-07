import { assertEquals } from 'jsr:@std/assert@1';
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import type { MenyoClient } from './client.ts';
import type { MenyoMenu } from './menu.ts';
import { runMenuSync } from './sync.ts';

const R = '11111111-1111-4111-8111-111111111111';

const menyoMenu = (priceMinor: number): MenyoMenu => ({
  schemaVersion: 1,
  place: { name: 'Fares', currency: 'EGP' },
  menus: [{
    id: 'menu_1',
    name: 'Main',
    categories: [{
      id: 'cat_grill', name: 'Grill', order: 0, translations: {},
      items: [{ id: 'item_kofta', name: 'Kofta', description: '', priceMinor, imageUrl: null, isSoldOut: false, isVegan: false, spicyLevel: 0, order: 0, translations: {}, modifiers: [] }],
    }],
  }],
});

/** Just enough of supabase-js for runMenuSync: query chains and rpc. */
function fakeAdmin() {
  const rpcs: string[] = [];
  const rows: Record<string, unknown[]> = {
    menyo_links: [{ menyo_link_id: 'clinkid0000000000000001', status: 'active', menu_sharing_enabled: true, last_sync_etag: null }],
    menu_sections: [],
    menu_items: [],
  };
  const chain = (table: string) => {
    const result = { data: rows[table] ?? [], error: null };
    const c = {
      select: () => c,
      eq: () => c,
      maybeSingle: () => Promise.resolve({ data: (rows[table] ?? [])[0] ?? null, error: null }),
      then: (resolve: (v: typeof result) => unknown) => Promise.resolve(result).then(resolve),
    };
    return c;
  };
  const admin = {
    from: chain,
    rpc: (fn: string) => (rpcs.push(fn), Promise.resolve({ data: { itemsCreated: 1 }, error: null })),
  } as unknown as SupabaseClient;
  return { admin, rpcs };
}

const menyoServing = (menus: MenyoMenu[]) => {
  let n = 0;
  return {
    getMenu: () => Promise.resolve({ ok: true as const, status: 200, etag: `e${n}`, data: menus[Math.min(n++, menus.length - 1)] }),
  } as unknown as MenyoClient;
};

Deno.test('apply goes ahead when the menu still matches the reviewed preview', async () => {
  const { admin, rpcs } = fakeAdmin();
  const client = menyoServing([menyoMenu(20000), menyoMenu(20000)]);
  const preview = await runMenuSync({ admin, client, restaurantId: R, mode: 'preview' });
  if (!preview.ok || preview.mode !== 'preview') throw new Error('preview failed');
  assertEquals(preview.fingerprint.length, 64);
  const applied = await runMenuSync({ admin, client, restaurantId: R, mode: 'apply', expectedFingerprint: preview.fingerprint });
  assertEquals(applied.ok, true);
  assertEquals(rpcs.includes('apply_menyo_menu_sync'), true);
});

Deno.test('apply is refused, and nothing written, when Menyo changed the menu after review', async () => {
  const { admin, rpcs } = fakeAdmin();
  const client = menyoServing([menyoMenu(20000), menyoMenu(26000)]);
  const preview = await runMenuSync({ admin, client, restaurantId: R, mode: 'preview' });
  if (!preview.ok || preview.mode !== 'preview') throw new Error('preview failed');
  const applied = await runMenuSync({ admin, client, restaurantId: R, mode: 'apply', expectedFingerprint: preview.fingerprint });
  assertEquals(applied, { ok: false, code: 'MENU_CHANGED', message: "Menyo's menu changed since you reviewed it. Review the new changes, then apply." });
  assertEquals(rpcs, []);
});

Deno.test('auto-sync (no reviewed fingerprint) still applies', async () => {
  const { admin, rpcs } = fakeAdmin();
  const applied = await runMenuSync({ admin, client: menyoServing([menyoMenu(20000)]), restaurantId: R, mode: 'apply' });
  assertEquals(applied.ok, true);
  assertEquals(rpcs.includes('apply_menyo_menu_sync'), true);
});
