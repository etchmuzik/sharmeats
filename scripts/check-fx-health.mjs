// Read-only preflight. Shows timing and availability, never keys, rates or operator notes.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { endpoint, isPublicKey, trackingConfig } from '../landing/scripts/tracking-config.mjs';

const currencies = ['EUR', 'GBP', 'RUB', 'USD'];

export function assessFx(rows, now = Date.now()) {
  if (!Array.isArray(rows) || !Number.isFinite(now)) throw new Error('Invalid FX response or clock');
  return currencies.map(currency => {
    const matches = rows.filter(row => row?.quote_currency === currency);
    if (!matches.length) return { currency, state: 'missing' };
    if (matches.length !== 1) return { currency, state: 'duplicate' };
    const [row] = matches;
    const start = Date.parse(row.effective_at);
    const end = Date.parse(row.stale_after);
    const rate = Number(row.rate);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start > now ||
        !Number.isFinite(rate) || rate < 0.05 || rate > 500 ||
        typeof row.source !== 'string' || !row.source.trim() || typeof row.stale !== 'boolean') {
      return { currency, state: 'invalid' };
    }
    const state = row.stale || now >= end ? 'expired'
      : row.source === 'baseline:static-table' ? 'planning_only'
      : end - now <= 24 * 3600_000 ? 'expires_within_24h' : 'fresh';
    return { currency, state, effectiveUtc: new Date(start).toISOString(), expiryUtc: new Date(end).toISOString() };
  });
}

export async function checkFx(config, request = fetch) {
  const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: key } = config;
  if (url !== endpoint || !isPublicKey(key)) throw new Error('Invalid public configuration');
  const response = await request(endpoint + '/rest/v1/rpc/current_fx_rates', {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { apikey: key, Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Rates unavailable');
  return assessFx(await response.json());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const results = await checkFx(await trackingConfig());
    console.log(JSON.stringify({ checkedUtc: new Date().toISOString(), results }, null, 2));
    if (results.some(row => !['fresh', 'expires_within_24h'].includes(row.state))) process.exitCode = 1;
  } catch {
    console.error('Unable to verify FX freshness. Check network and public browser configuration.');
    process.exitCode = 2;
  }
}
