// Private login links against a real local Supabase: Auth, database and the two
// functions, with made-up people. Refuses anything but this computer.
//
//   bash scripts/staging-local-up.sh, with [auth.mfa.totp] enabled in the
//   stack's config, then
//   DENO=deno node scripts/qa/login-links-stack.mjs          run the checks
//   DENO=deno node scripts/qa/login-links-stack.mjs --serve  keep the gateway up
//
// The gateway on 54330 sends /functions/v1/* to the functions and the rest to
// Supabase, so the dashboards and the website can be opened against it.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const STACK = 'http://127.0.0.1:54321';
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const GATEWAY = 54330;
const BACKEND = 54333;
const env = Object.fromEntries(execFileSync('supabase', ['status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  .split('\n').map(line => /^(\w+)="?(.*?)"?$/.exec(line)).filter(Boolean).map(m => [m[1], m[2]]));
assert.equal(env.API_URL, STACK, 'Only a stack on this computer');
const ANON = env.ANON_KEY, SERVICE = env.SERVICE_ROLE_KEY;

const sql = q => execFileSync('psql', [DB, '-XAtqv', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const functions = { 'admin-accounts': 54331, 'partner-start': 54332 };
let logs = '', ready = false;
const children = Object.entries(functions).map(([name, port]) => {
  const child = spawn(process.env.DENO ?? 'deno', ['run', '--allow-net', '--allow-env', `supabase/functions/${name}/index.ts`], {
    env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SUPABASE_URL: `http://127.0.0.1:${BACKEND}/${name}`, SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, NO_PROXY: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  child.on('exit', c => { logs += `${name} stopped with ${c}\n`; });
  return child;
});
const gateway = http.createServer((req, res) => {
  const name = /^\/functions\/v1\/([\w-]+)/.exec(req.url)?.[1];
  if (name && !functions[name]) { res.writeHead(404).end(); return; }
  const out = http.request({ host: '127.0.0.1', port: name ? functions[name] : 54321, path: req.url, method: req.method, headers: req.headers }, back => {
    if (name && back.statusCode >= 500) console.error(`${name} answered ${back.statusCode}\n${logs.slice(-1000)}`);
    res.writeHead(back.statusCode, back.headers); back.pipe(res);
  });
  out.on('error', e => { if (name && ready) console.error(`${name}: ${e.code}\n${logs.slice(-1000)}`); if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(out);
}).listen(GATEWAY, '127.0.0.1');
// The functions reach Supabase through here, so a check can hold one of their
// requests, let something else happen, and then let it go on.
let hold = null;
const backend = http.createServer(async (req, res) => {
  const [, name, path] = /^\/([\w-]+)(\/.*)$/.exec(req.url);
  const parts = []; for await (const part of req) parts.push(part);
  if (hold?.name === name && ++hold.seen === hold.at) { hold.reached(); await hold.release; }
  const out = http.request({ host: '127.0.0.1', port: 54321, path, method: req.method, headers: { ...req.headers, host: '127.0.0.1:54321' } }, back => {
    res.writeHead(back.statusCode, back.headers); back.pipe(res);
  });
  out.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  out.end(Buffer.concat(parts));
}).listen(BACKEND, '127.0.0.1');
/** Starts work, stops its n-th request to Supabase, runs meanwhile, then lets
 *  it finish. Null when the work makes fewer requests than that. */
const during = async (name, at, work, meanwhile) => {
  let go, reached;
  const arrived = new Promise(r => { reached = r; });
  hold = { name, at, seen: 0, reached, release: new Promise(r => { go = r; }) };
  const running = work();
  const first = await Promise.race([arrived.then(() => 'held'), running.then(() => 'done')]);
  hold = null;
  if (first === 'done') return null;
  try { await meanwhile(); } finally { go(); }
  return running;
};
const stop = () => { children.forEach(c => c.kill()); gateway.close(); backend.close(); };
process.on('exit', stop);

const call = async (path, { token = ANON, body, method = 'POST', key = ANON } = {}) => {
  const res = await fetch(`http://127.0.0.1:${GATEWAY}${path}`, { method, headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};
const signIn = (email, password) => call('/auth/v1/token?grant_type=password', { body: { email, password } });
const admin = (token, body) => call('/functions/v1/admin-accounts', { token, body });
const open = token => call('/functions/v1/partner-start', { body: { token } });
const rpc = (name, body, token, key) => call(`/rest/v1/rpc/${name}`, { token, body, key });
const make = async (email, role) => {
  const password = randomBytes(12).toString('hex');
  const { data } = await call('/auth/v1/admin/users', { token: SERVICE, key: SERVICE, body: { email, password, email_confirm: true } });
  if (role !== 'customer') sql(`update public.users set role='${role}' where id='${data.id}'`);
  return { id: data.id, email, password, token: (await signIn(email, password)).data.access_token };
};
/** The six digits an authenticator app would show now. */
const code = secret => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/=+$/, '')].map(c => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
};

// The first start on a new computer downloads the functions' libraries.
const answers = async (name, ask, status) => {
  for (let i = 0; i < 300; i++) { if (await ask().then(r => r.status, () => 0) === status) return; await sleep(300); }
  console.error(logs.slice(-2000));
  assert.fail(`${name} did not start`);
};
await answers('partner-start', () => open('x'), 410);
await answers('admin-accounts', () => admin(ANON, {}), 401);
ready = true;

const run = String(Date.now()).slice(-8);
const phone = n => `010${String(Number(run) + n).padStart(8, '0').slice(-8)}`;
const boss = await make(`boss-${run}@example.test`, 'admin');
const noCode = await make(`nocode-${run}@example.test`, 'admin');
const customer = await make(`customer-${run}@example.test`, 'customer');
{
  const { data: factor } = await call('/auth/v1/factors', { token: boss.token, body: { factor_type: 'totp', friendly_name: 'qa' } });
  const { data: challenge } = await call(`/auth/v1/factors/${factor.id}/challenge`, { token: boss.token, body: {} });
  const { data: session } = await call(`/auth/v1/factors/${factor.id}/verify`, { token: boss.token, body: { challenge_id: challenge.id, code: code(factor.totp.secret) } });
  assert.ok(session.access_token, 'authenticator sign-in');
  Object.assign(boss, { token: session.access_token, refresh: session.refresh_token, secret: factor.totp.secret });
}

if (process.argv.includes('--serve')) {
  console.log(JSON.stringify({ gateway: `http://127.0.0.1:${GATEWAY}`, email: boss.email, password: boss.password, secret: boss.secret, run }));
  await new Promise(() => {});
}

let passed = 0;
const secrets = [];
const check = async (name, work) => { await work(); passed++; console.log(`ok ${name}`); };
const rider = async (n, more = {}) => {
  const r = await admin(boss.token, { action: 'create_rider', link: true, name: `Fixture ${n}`, phone: phone(n), vehicle: 'motorbike', plate: '', ...more });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  secrets.push(r.data.link_token);
  return { ...r.data, profile: sql(`select profile_id from public.drivers where id='${r.data.driver_id}'`) };
};
const newLogin = async (body, link = true) => {
  const r = await admin(boss.token, { action: 'new_login', link, ...body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(link ? 'password' in r.data : 'link_token' in r.data, false);
  secrets.push(r.data.link_token ?? r.data.password);
  return r;
};
const shown = async token => { const r = await open(token); assert.equal(r.status, 200, JSON.stringify(r.data)); secrets.push(r.data.password); return r.data; };
const ended = async token => { const r = await open(token); assert.deepEqual([r.status, r.data], [410, { error: 'link_ended' }]); };
const state = async (id, kind = 'driver') => (await rpc('admin_login_status', { p_kind: kind }, boss.token)).data.find(row => row.record_id === id);

try {
  await check('one press gives a link, no password, and an easy email', async () => {
    const r = await rider(1);
    assert.equal(r.email, `${phone(1)}@sharmeats.com`);
    assert.match(r.link_token, /^[0-9a-f]{40}$/);
    assert.equal('password' in r, false);
    assert.equal((await state(r.driver_id)).link_state, 'sent');
    assert.equal(sql(`select count(*) from private.login_links where token_hash like '%${r.link_token}%'`), '0', 'only a hash is stored');
    const login = await shown(r.link_token);
    assert.equal(login.kind, 'driver'); assert.equal(login.name, 'Fixture 1'); assert.equal(login.login, r.email);
    assert.match(login.password, /^[b-z]{4}-[2-9]{4}-[b-z]{4}$/);
    assert.equal((await state(r.driver_id)).link_state, 'opened');
    const session = await signIn(login.login, login.password);
    assert.equal(session.status, 200);
    assert.equal((await state(r.driver_id)).link_state, 'used');
    await ended(r.link_token);
    // Signed in, and still not approved for work.
    assert.equal((await rpc('my_driver_state', {}, session.data.access_token)).data[0].state, 'pending');
    assert.equal(sql(`select is_verified from public.drivers where id='${r.driver_id}'`), 'f');
  });

  await check('only an admin with the authenticator code can make, reset or cancel', async () => {
    const r = await rider(2);
    for (const body of [{ action: 'create_rider', link: true, name: 'No', phone: phone(90) }, { action: 'new_login', link: true, kind: 'driver', record_id: r.driver_id }]) {
      assert.deepEqual([(await admin(noCode.token, body)).data.error], ['mfa_required']);
      assert.equal((await admin(customer.token, body)).data.error, 'not_admin');
      assert.equal((await admin(ANON, body)).status, 401);
    }
    for (const token of [noCode.token, customer.token, ANON]) {
      assert.notEqual((await rpc('admin_cancel_login_link', { p_profile_id: r.profile }, token)).status, 200);
      assert.notEqual((await rpc('admin_begin_login', { p_kind: 'driver', p_record_id: r.driver_id, p_profile_id: r.profile, p_link: false, p_new: false }, token)).status, 200);
      assert.notEqual((await rpc('open_login_link', { p_proof: 'x' }, token)).status, 200);
    }
    assert.notEqual((await rpc('open_login_link', { p_proof: 'x' }, boss.token)).status, 200, 'not even an admin');
    assert.equal((await state(r.driver_id)).link_state, 'sent');
  });

  await check('a lost answer, a second tab and ten presses at once all show the one password that works', async () => {
    const r = await rider(3);
    const first = await shown(r.link_token);
    const answers = await Promise.all(Array.from({ length: 10 }, () => open(r.link_token)));
    for (const a of answers) assert.deepEqual([a.status, a.data], [200, first]);
    assert.equal((await signIn(r.email, first.password)).status, 200);
    await ended(r.link_token);
  });

  await check('presses past the limit are refused, also all at once', async () => {
    const r = await rider(4);
    const answers = await Promise.all(Array.from({ length: 30 }, () => open(r.link_token)));
    assert.equal(answers.filter(a => a.status === 200).length, 20);
    assert.equal(answers.filter(a => a.status === 410).length, 10);
    await ended(r.link_token);
  });

  await check('an opening that hangs can never undo a cancel, a newer link or a sign-in', async () => {
    const cancel = r => rpc('admin_cancel_login_link', { p_profile_id: r.profile }, boss.token).then(a => assert.equal(a.data, true));
    let held = 0, n = 40;
    for (const kind of ['cancelled', 'replaced', 'replaced and opened', 'shown on the spot', 'signed in from another tab']) {
      for (let at = 1; ; at++) {
        const r = await rider(n++);
        let now = null, before = null;
        const late = await during('partner-start', at, () => open(r.link_token), async () => {
          if (kind === 'cancelled') { await cancel(r); return; }
          if (kind.startsWith('replaced')) {
            const { link_token } = (await newLogin({ kind: 'driver', record_id: r.driver_id })).data;
            now = kind === 'replaced' ? () => shown(link_token).then(a => a.password) : (p => () => p)((await shown(link_token)).password);
          } else if (kind === 'shown on the spot') {
            const { password } = (await newLogin({ kind: 'driver', record_id: r.driver_id }, false)).data;
            now = () => password;
          } else {
            before = await rpc('open_login_link', { p_proof: createHash('sha256').update(r.link_token).digest('hex') }, SERVICE, SERVICE);
            before = before.data[0].password; now = () => before;
            assert.equal((await signIn(r.email, before)).status, 200);
          }
        });
        if (!late) break;
        held++;
        assert.deepEqual([late.status, late.data], [410, { error: 'link_ended' }], `${kind}, request ${at} held`);
        if (now) assert.equal((await signIn(r.email, await now())).status, 200, `${kind}: the current password still works`);
        await ended(r.link_token);
      }
    }
    assert.equal(held, 5, 'one request to hold in each case, because an opening is a single step');
  });

  await check('an opening waits for a cancel that is halfway, then finds the link ended', async () => {
    const r = await rider(79);
    const cancelling = execFile('psql', [DB, '-Xqc', `begin; update private.login_links set ended_at=clock_timestamp(), salt=null where profile_id='${r.profile}'; select pg_sleep(1.5); commit`]);
    await sleep(500);
    const begun = Date.now();
    await ended(r.link_token);
    assert.ok(Date.now() - begun > 500, 'it waited');
    await new Promise(done => { if (cancelling.exitCode !== null) done(); else cancelling.on('exit', done); });
  });

  await check('two new logins at once leave exactly one that works', async () => {
    const r = await rider(80);
    for (let at = 1; ; at++) {
      let here = null;
      const slow = await during('admin-accounts', at, () => newLogin({ kind: 'driver', record_id: r.driver_id }), async () => {
        here = (await newLogin({ kind: 'driver', record_id: r.driver_id }, false)).data.password;
      });
      if (!slow) { assert.ok(at > 2); break; }
      const link = await open(slow.data.link_token);
      const works = [here, link.data.password].filter(Boolean);
      const signed = await Promise.all(works.map(async p => (await signIn(r.email, p)).status === 200));
      assert.equal(signed.filter(Boolean).length, 1, `request ${at} held`);
      if (link.status === 200) assert.ok(signed.at(-1), 'an open link shows a password that works');
    }
  });

  await check('a cancelled link takes the password it showed with it', async () => {
    const r = await rider(81);
    const { password } = await shown(r.link_token);
    assert.equal((await rpc('admin_cancel_login_link', { p_profile_id: r.profile }, boss.token)).data, true);
    assert.equal((await signIn(r.email, password)).status, 400);
    await ended(r.link_token);
  });

  await check('expired, cancelled, replaced and made-up links all end the same way', async () => {
    const r = await rider(5);
    sql(`update private.login_links set expires_at=now()-interval '1 second' where profile_id='${r.profile}'`);
    await ended(r.link_token);
    assert.equal((await state(r.driver_id)).link_state, 'expired');
    const again = await newLogin({ kind: 'driver', record_id: r.driver_id });
    const newest = await newLogin({ kind: 'driver', record_id: r.driver_id });
    await ended(again.data.link_token);
    assert.equal((await rpc('admin_cancel_login_link', { p_profile_id: r.profile }, boss.token)).data, true);
    await ended(newest.data.link_token);
    assert.equal((await state(r.driver_id)).link_state, 'cancelled');
    for (const token of ['f'.repeat(40), '', null, 'F'.repeat(40), "' or 1=1"]) await ended(token);
  });

  await check('a new login ends the old password and open sessions', async () => {
    const r = await rider(6);
    const old = await shown(r.link_token);
    const session = (await signIn(r.email, old.password)).data;
    const fresh = await newLogin({ kind: 'driver', record_id: r.driver_id });
    assert.equal((await signIn(r.email, old.password)).status, 400);
    assert.equal((await call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh_token } })).status, 400);
    assert.equal((await state(r.driver_id)).link_state, 'sent');
    assert.equal((await signIn(r.email, (await shown(fresh.data.link_token)).password)).status, 200);
    // Shown on the spot instead: works once made, and ends an open link.
    const link = await newLogin({ kind: 'driver', record_id: r.driver_id });
    const here = await newLogin({ kind: 'driver', record_id: r.driver_id }, false);
    await ended(link.data.link_token);
    assert.equal((await signIn(r.email, here.data.password)).status, 200);
  });

  await check('a link dies with the access it was for', async () => {
    const off = await rider(7), blocked = await rider(8), other = await rider(9);
    sql(`update public.drivers set is_active=false where id='${off.driver_id}'`);
    await ended(off.link_token);
    sql(`update public.users set is_blocked=true where id='${blocked.profile}'`);
    await ended(blocked.link_token);
    sql(`update public.users set role='customer' where id='${other.profile}'`);
    await ended(other.link_token);
    sql(`update public.users set role='driver' where id='${other.profile}'`);
    assert.equal((await rpc('admin_delete_driver', { p_id: other.driver_id }, boss.token)).data.result, 'deleted');
    await ended(other.link_token);
  });

  await check('a restaurant owner gets the same, and only for their own login', async () => {
    const place = sql(`select id from public.restaurants r where not is_active and vertical_id='food' and merchant_type='third_party' and onboarding_status='live'
      and not exists(select from public.merchant_staff s where s.restaurant_id=r.id) order by id limit 1`);
    const r = await admin(boss.token, { action: 'onboard_restaurant', link: true, owner_name: 'Fixture Owner', owner_phone: phone(20), proof: 'Met at the counter', restaurant_id: place });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal('password' in r.data, false);
    secrets.push(r.data.link_token);
    const login = await shown(r.data.link_token);
    assert.equal(login.kind, 'restaurant');
    const session = await signIn(login.login, login.password);
    assert.equal(session.status, 200);
    await ended(r.data.link_token);
    assert.equal(sql(`select is_active or is_open from public.restaurants where id='${place}'`), 'f', 'still hidden and closed');
    const again = await newLogin({ kind: 'restaurant', record_id: place, profile_id: r.data.profile_id });
    // Nobody else's login can be reached through this restaurant or a driver.
    const driver = await rider(21);
    for (const [kind, record, profile] of [['restaurant', place, boss.id], ['restaurant', place, noCode.id], ['restaurant', place, customer.id],
      ['restaurant', place, driver.profile], ['restaurant', driver.driver_id, r.data.profile_id], ['driver', place, undefined]]) {
      const refused = await admin(boss.token, { action: 'new_login', link: true, kind, record_id: record, profile_id: profile });
      assert.equal(refused.data.error, 'not_eligible', JSON.stringify(refused.data));
    }
    assert.equal((await signIn(noCode.email, noCode.password)).status, 200, 'a refused request changes no password');
    sql(`delete from public.merchant_staff where restaurant_id='${place}'`);
    await ended(again.data.link_token);
    // With its only login gone, a hidden restaurant can get a new one.
    sql(`update public.restaurants set onboarding_status='live' where id='${place}'`);
    const next = await admin(boss.token, { action: 'onboard_restaurant', link: true, owner_name: 'Fixture Next', owner_phone: phone(22), proof: 'Met at the counter', restaurant_id: place });
    assert.equal(next.status, 200, JSON.stringify(next.data));
    secrets.push(next.data.link_token);
    sql(`delete from public.merchant_staff where restaurant_id='${place}'`);
    sql(`update public.restaurants set onboarding_status='live' where id='${place}'`);
  });

  await check('a dashboard page opened before the release still works', async () => {
    const r = await admin(boss.token, { action: 'create_rider', name: 'Fixture Old', phone: phone(30), vehicle: 'car', plate: '' });
    assert.equal(r.status, 200);
    assert.equal((await signIn(r.data.email, r.data.password)).status, 200);
    const reset = await admin(boss.token, { action: 'reset_rider_password', driver_id: r.data.driver_id });
    secrets.push(r.data.password, reset.data.password);
    assert.equal((await signIn(r.data.email, reset.data.password)).status, 200);
    assert.equal((await admin(boss.token, { action: 'create_rider', link: true, name: 'Twice', phone: phone(30) })).data.error, 'account_exists');
  });

  await check('the log names who and what, and no secret is written anywhere', async () => {
    const actions = sql(`select string_agg(distinct action,',' order by action) from private.admin_record_log where admin_id='${boss.id}'`);
    for (const action of ['login_made', 'login_link', 'login_shown', 'login_cancelled']) assert.ok(actions.includes(action), action);
    const stored = sql(`select coalesce(string_agg(l::text,' '),'') from private.login_links l`) + sql(`select coalesce(string_agg(l::text,' '),'') from private.admin_record_log l`);
    for (const secret of secrets) { assert.ok(!logs.includes(secret)); assert.ok(!stored.includes(secret)); }
  });
  console.log(`${passed} checks passed`);
} finally { stop(); }
process.exit(0);
