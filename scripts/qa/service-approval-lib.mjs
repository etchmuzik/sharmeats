// What the grocery and pharmacy checks share. Loopback only: it stops unless the
// disposable local stack answers, and the keys stay in this process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

export const API = 'http://127.0.0.1:54321';
// The output holds keys. It stays in this process.
const status = execFileSync('supabase', ['status', '-o', 'env', '--workdir', process.env.STACK_DIR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const fields = Object.fromEntries([...status.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
assert.equal(new URL(fields.API_URL).origin, API, 'only the disposable stack');
export const anon = fields.ANON_KEY, service = fields.SERVICE_ROLE_KEY;
export const DATABASE = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
export const sql = query => execFileSync('psql', [DATABASE, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export async function call(token, path, body, method = 'POST', type = 'application/json') {
  const response = await fetch(API + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(30_000), body: type === 'application/json' ? JSON.stringify(body) : body,
    headers: { apikey: token === service ? service : anon, authorization: `Bearer ${token}`, 'content-type': type, prefer: 'return=representation' },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${data?.message ?? data?.msg ?? data?.error ?? `HTTP ${response.status}`} ${data?.details ?? ''}`);
  return data;
}
export const rpc = (user, name, args = {}) => call(user.token, `/rest/v1/rpc/${name}`, args);
export async function account(label) {
  const email = `${label}-${randomUUID()}@example.test`, password = randomBytes(18).toString('base64url');
  const { id } = await call(service, '/auth/v1/admin/users', { email, password, email_confirm: true });
  const session = await call(anon, '/auth/v1/token?grant_type=password', { email, password });
  return { id, email, password, token: session.access_token };
}
export function code(secret) {
  const bits = [...secret.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))), counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest(), at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
export async function withAuthenticator(user) {
  const factor = await call(user.token, '/auth/v1/factors', { factor_type: 'totp', friendly_name: 'Made-up authenticator' });
  const challenge = await call(user.token, `/auth/v1/factors/${factor.id}/challenge`, {});
  user.secret = factor.totp.secret;
  user.token = (await call(user.token, `/auth/v1/factors/${factor.id}/verify`, { challenge_id: challenge.id, code: code(factor.totp.secret) })).access_token;
}
