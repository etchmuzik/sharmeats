import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The loopback database supplies only anonymous event facts for the comparison.
// All report reads below use sessions obtained through standard Supabase Auth.
export async function verifyScorecardAuthority({ fixture, output, admin }) {
  const api = new URL(fixture.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const own = 'e2e10000-0000-4000-8000-000000000001';
  const other = 'e2e00000-0000-4000-8000-000000000010';
  const report = { p_restaurant_id: own, p_days: 7 };
  const assurance = await admin.data(admin.sb.auth.mfa.getAuthenticatorAssuranceLevel(), 'Dashboard admin assurance');
  assert.equal(assurance.currentLevel, 'aal2');

  async function post(path, body, token = fixture.anonKey) {
    const response = await fetch(new URL(path, api), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  async function session(role) {
    const user = fixture.users[role];
    const signed = await post('/auth/v1/token?grant_type=password', { email: user.email, password: user.password });
    assert.equal(signed.status, 200);
    assert.equal(signed.body.user.id, user.id);
    return signed.body.access_token;
  }
  const singlePath = '/rest/v1/rpc/restaurant_scorecard';
  const fleetPath = '/rest/v1/rpc/all_restaurant_scorecards';
  const [single] = await admin.data(admin.sb.rpc('restaurant_scorecard', report), 'Admin restaurant scorecard');
  const fleet = await admin.data(admin.sb.rpc('all_restaurant_scorecards', { p_days: 7 }), 'Admin fleet scorecard');
  const row = fleet.find(entry => entry.restaurant_id === own);
  assert.ok(row);
  for (const key of ['orders', 'acceptance_rate', 'reject_rate', 'cancel_rate', 'on_time_rate', 'avg_prep_minutes', 'avg_food_rating']) {
    assert.equal(row[key], single[key], key);
  }

  // Reconcile actual first-day customer cancellations and the kitchen's signed
  // history. Fetch status evidence only; never emit tickets or account details.
  const observations = JSON.parse(execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', `
      select json_agg(json_build_object('status', o.status, 'accepted', o.accepted_at is not null,
        'confirmed', exists(select from public.order_status_events e where e.order_id=o.id
          and (e.status='accepted' or (e.status in ('preparing','ready') and e.actor_id is not null
          and e.actor_role in ('merchant_staff','admin','dispatcher'))))))
      from public.orders o where o.restaurant_id='${own}' and o.placed_at between now()-interval '7 days' and now()
    `], { encoding: 'utf8' }));
  const booked = order => order.accepted || order.confirmed ||
    ['accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery', 'delivered'].includes(order.status);
  const beforeAcceptance = observations.filter(order => order.status === 'cancelled' && !booked(order)).length;
  assert.ok(beforeAcceptance >= 5, 'First-day buyer fixtures must include cancellations before acceptance');
  assert.equal(single.orders, observations.length);
  assert.equal(single.accepted, observations.filter(booked).length);
  assert.equal(single.cancelled, observations.filter(order => order.status === 'cancelled').length);
  assert.ok(single.delivered >= 2 && single.avg_prep_minutes !== null && single.on_time_rate !== null);

  const cook = await session('cook');
  const customer = await session('customer_en');
  const merchantReport = await post(singlePath, report, cook);
  assert.equal(merchantReport.status, 200);
  assert.deepEqual(merchantReport.body, [single]);
  for (const response of await Promise.all([
    post(singlePath, { ...report, p_restaurant_id: other }, cook),
    post(fleetPath, { p_days: 7 }, cook),
    post(singlePath, report, customer),
    post(fleetPath, { p_days: 7 }, customer),
  ])) {
    assert.ok(response.status >= 400);
    assert.equal(response.body.message, 'NOT_AUTHORIZED');
  }
  writeFileSync(join(output, 'scorecard-authority.json'), JSON.stringify({
    assurance: assurance.currentLevel, days: 7, restaurantOrders: single.orders, accepted: single.accepted,
    cancelled: single.cancelled, cancellationsBeforeAcceptance: beforeAcceptance, averageObservedPrepMinutes: single.avg_prep_minutes,
    onTimeRate: single.on_time_rate, adminFleetMatches: true, merchantOwnMatches: true, deniedRoleReads: 4,
  }, null, 2));
}
