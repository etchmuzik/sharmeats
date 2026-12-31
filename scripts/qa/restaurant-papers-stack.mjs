// Turning the business papers off and on again while a restaurant is taking
// orders, against the disposable local Supabase stack with every migration:
// real sign-ins, the real checkout and the real kitchen steps. Every account,
// restaurant and order here is made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { signedDashboardAdmin } from './operator-support-browser.mjs';

const API = 'http://127.0.0.1:54321';
// The output holds keys. It stays in this process.
const status = execFileSync('supabase', ['status', '-o', 'env', '--workdir', process.env.STACK_DIR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const fields = Object.fromEntries([...status.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
assert.equal(new URL(fields.API_URL).origin, API, 'only the disposable stack');
const anon = fields.ANON_KEY, service = fields.SERVICE_ROLE_KEY;
const sql = query => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();
const step = text => console.log(`ok  ${text}`);

async function call(token, path, body, method = 'POST') {
  const response = await fetch(API + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(60_000), body: JSON.stringify(body),
    headers: { apikey: token === service ? service : anon, authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(data?.message ?? data?.msg ?? `HTTP ${response.status}`);
  return data;
}
const rpc = (user, name, args) => call(user.token, `/rest/v1/rpc/${name}`, args);
async function account(label) {
  const email = `${label}-${randomUUID()}@example.test`, password = randomBytes(18).toString('base64url');
  const { id } = await call(service, '/auth/v1/admin/users', { email, password, email_confirm: true });
  const session = await call(anon, '/auth/v1/token?grant_type=password', { email, password });
  return { id, email, password, token: session.access_token };
}

const [owner, late, admin, guest1, guest2, guest3] = await Promise.all(['owner', 'late', 'admin', 'guest1', 'guest2', 'guest3'].map(account));
[guest1, guest2, guest3].forEach((guest, i) => { guest.phone = `+20100000001${i}`; });
sql(`update public.users set role='admin' where id='${admin.id}'`);
admin.token = (await signedDashboardAdmin({ url: API, anonKey: anon, users: { support_admin: admin } })).session.access_token;
sql(`insert into public.addresses(id,user_id,kind,label,street_text,building,geo) select gen_random_uuid(),u,'street','Home','Made-up Street','1',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography
  from unnest(array['${guest1.id}','${guest2.id}','${guest3.id}']::uuid[]) u`);

async function apply(user, name) {
  const id = await rpc(user, 'apply_as_restaurant', { p_name: name, p_description: '', p_cuisines: [], p_phone: '01000000000', p_address: 'Behind the made-up market',
    p_zone: 'naama', p_lat: 27.9107, p_lng: 34.3305, p_is_open_24h: true, p_prep_low: 20, p_prep_high: 30, p_payout_method: 'wallet', p_payout_bank_name: '',
    p_payout_iban: '', p_payout_wallet: '01000000000', p_payout_holder: 'Made-up Owner', p_terms_version: '2026-12-30-merchant-v2' });
  sql(`with s as (insert into public.menu_sections(restaurant_id,name) values('${id}','Grills') returning id)
    insert into public.menu_items(restaurant_id,section_id,name,price_egp) select '${id}',id,'Kofta',150 from s`);
  return id;
}
const papers = required => rpc(admin, 'admin_set_restaurant_papers_required', { p_required: required });
const approve = id => rpc(admin, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve', p_reason: null });
const setOpen = async (user, id, open) => {
  const rows = await call(user.token, `/rest/v1/restaurants?id=eq.${id}&select=is_open`, { is_open: open }, 'PATCH');
  assert.deepEqual(rows.map(row => row.is_open), [open]);
};
const seen = async id => (await fetch(`${API}/rest/v1/restaurants?id=eq.${id}&select=is_open`, { headers: { apikey: anon } }).then(answer => answer.json()));
async function order(guest) {
  const dish = sql(`select id from public.menu_items where restaurant_id='${kitchen}'`), address = sql(`select id from public.addresses where user_id='${guest.id}'`);
  const [quote] = await rpc(guest, 'quote_checkout', { p_restaurant_id: kitchen, p_address_id: address, p_subtotal_egp: 150, p_tip_egp: 0, p_promo_code: null });
  const [receipt] = await rpc(guest, 'place_order', { p_restaurant_id: kitchen, p_address_id: address, p_payment_method: 'cash_on_delivery', p_customer_phone: guest.phone,
    p_idempotency_key: randomUUID(), p_expected_total_egp: quote.total_egp,
    p_cart: [{ item_id: dish, quantity: 1, modifier_option_ids: [], expected_item_name: 'Kofta', expected_modifier_labels: {}, modifier_quantities: {},
      expected_base_price_egp: 150, expected_modifier_prices: {}, notes: null }] });
  return receipt.id;
}
const advance = async (id, ...steps) => {
  for (const to of steps) {
    await rpc(owner, 'advance_order_status', { p_order_id: id, p_new_status: to, p_note: null });
    assert.equal(sql(`select status from public.orders where id='${id}'`), to);
  }
};

assert.equal(sql('select private.restaurant_papers_required()'), 't', 'papers are needed until the team decides otherwise');
const kitchen = await apply(owner, `Made-up Papers Grill ${randomUUID().slice(0, 8)}`);
await assert.rejects(approve(kitchen), /KYC_INCOMPLETE/);
step('after the release a new restaurant still needs its papers');

try {
  await assert.rejects(rpc(owner, 'admin_set_restaurant_papers_required', { p_required: false }));
  await papers(false);
  assert.deepEqual(await seen(kitchen), [], 'the switch shows nobody by itself');
  await approve(kitchen);
  assert.deepEqual(await seen(kitchen), [{ is_open: false }]);
  await setOpen(owner, kitchen, true);
  const running = await order(guest1);
  await advance(running, 'accepted');
  step('without papers: approved by the team, opened by its owner, first order accepted');

  await papers(true);
  assert.deepEqual(await seen(kitchen), [{ is_open: true }], 'nobody is closed by the switch');
  await advance(running, 'preparing', 'ready');
  const next = await order(guest2);
  await advance(next, 'accepted', 'preparing');
  step('papers asked for again: the running order goes on and a new customer can order');

  await setOpen(owner, kitchen, false);
  await assert.rejects(order(guest3));
  await setOpen(owner, kitchen, true);
  await order(guest3);
  assert.ok((await rpc(admin, 'admin_restaurants_missing_papers', {})).some(row => row.restaurant_id === kitchen && row.approved === 0));
  step('it closes, opens the next day and takes orders, and the team still sees which papers are missing');

  const second = await apply(late, `Made-up Late Grill ${randomUUID().slice(0, 8)}`);
  await assert.rejects(approve(second), /KYC_INCOMPLETE/);
  assert.deepEqual(await seen(second), []);
  step('a restaurant that comes after the switch needs its papers');
} finally {
  await papers(true);
}
console.log('PASS restaurant papers off and on again on the real stack');
