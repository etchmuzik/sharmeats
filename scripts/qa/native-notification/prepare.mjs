import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const role = process.argv[2], out = process.env.RUNNER_TEMP;
assert.ok(['driver', 'customer'].includes(role) && out);
const accounts = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
assert.equal(new URL(accounts.url).origin, 'http://127.0.0.1:54321');
const evidence = JSON.parse(readFileSync(process.env.E2E_EVIDENCE_PATH, 'utf8'));
const row = evidence.results.find(result => result.locale === 'en');
const actor = accounts.users[role === 'driver' ? 'driver_b' : 'customer_en'];
assert.ok(row && /^[0-9a-f-]{36}$/i.test(row.orderId) && actor?.id);
assert.ok(Number.isSafeInteger(row.totalEgp) && row.totalEgp > 0 && row.payment === 'paid' && row.cashEntries === 1);
const receipt = execFileSync('psql', ['-XAt', '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-c',
  "select short_code from public.orders where id = '" + row.orderId + "'::uuid"], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } }).trim();
assert.match(receipt, /^[a-zA-Z0-9-]+$/);
mkdirSync(join(out, 'native-notification-private'), { mode: 0o700, recursive: true });
writeFileSync(join(out, 'native-notification-private/context.json'), JSON.stringify({
  actor: actor.id, login: { email: actor.email, password: actor.password },
  cold: { event: 'new_message', orderId: row.orderId },
  background: { event: role === 'driver' ? 'driver_handoff_update' : 'order_status', orderId: row.orderId },
}), { mode: 0o600, flag: 'wx' });
writeFileSync(join(out, 'native-notification-expected.json'), JSON.stringify({ role, orderId: row.orderId,
  cold: row.chatBodies[0], background: receipt, paidCash: 'Cash payment recorded · ' + row.totalEgp + ' EGP' }));
writeFileSync(process.env.GITHUB_ENV, 'EXPO_PUBLIC_SUPABASE_ANON_KEY=' + accounts.anonKey + '\n', { flag: 'a' });
const customer = role === 'customer';
const screen = readFileSync(new URL('screen.tsx.in', import.meta.url), 'utf8')
  .replace('__CLIENT__', customer ? '../src/data/supabase/client' : '../src/supabase')
  .replace('__CUSTOMER_IMPORTS__', customer ? "import { useSession } from '../src/store/session';\nimport { CURRENT_TERMS_VERSION } from '../src/legal';" : '')
  .replace('__CUSTOMER_SETUP__', customer ? [
    "const accepted = await client.rpc('record_terms_acceptance', { p_version: CURRENT_TERMS_VERSION });",
    "if (accepted.error) throw new Error();",
    "useSession.getState().setLocale('en'); useSession.getState().markPushPrimerAsked();",
    "useSession.getState().signIn('+201000000000');",
  ].join('\n      ') : '');
writeFileSync(join('apps', role, 'app', 'native-notification-fixture.tsx'), screen, { flag: 'wx' });
