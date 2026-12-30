import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessFx, checkFx } from './check-fx-health.mjs';
import { endpoint } from '../landing/scripts/tracking-config.mjs';

const now = Date.parse('2026-07-30T08:30:00Z');
const row = {
  quote_currency: 'EUR', source: 'manual', rate: '55.12', stale: false,
  effective_at: '2026-07-30T08:00:00Z', stale_after: '2026-08-01T08:00:00Z',
};

test('checks the four quotes independently and warns before expiry', () => {
  const results = assessFx([row,
    { ...row, quote_currency: 'GBP', stale_after: '2026-07-31T08:00:00Z' },
    { ...row, quote_currency: 'RUB', stale_after: '2026-07-30T08:30:00Z' },
  ], now);
  assert.deepEqual(results.map(item => item.state), ['fresh', 'expires_within_24h', 'expired', 'missing']);
  assert.equal('rate' in results[0], false);
});

test('declines seed data, duplicate, server-stale, future and malformed observations', () => {
  assert.equal(assessFx([row, row], now)[0].state, 'duplicate');
  assert.equal(assessFx([{ ...row, source: 'baseline:static-table' }], now)[0].state, 'planning_only');
  assert.equal(assessFx([{ ...row, stale: true }], now)[0].state, 'expired');
  for (const patch of [{ effective_at: '2026-07-31T08:00:00Z' }, { stale_after: '' }, { stale: null }, { rate: 0 }]) {
    assert.equal(assessFx([{ ...row, ...patch }], now)[0].state, 'invalid');
  }
});

test('only issues a public GET to the expected endpoint and never follows redirects', async () => {
  const config = { NEXT_PUBLIC_SUPABASE_URL: endpoint, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_' + 'x'.repeat(32) };
  let calls = 0;
  const mock = async (url, options) => {
    calls++;
    assert.equal(url, endpoint + '/rest/v1/rpc/current_fx_rates');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => [] };
  };
  await checkFx(config, mock);
  await assert.rejects(checkFx({ ...config, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'private' }, mock));
  await assert.rejects(checkFx({ ...config, NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid' }, mock));
  assert.equal(calls, 1);
  await assert.rejects(checkFx(config, async () => ({ ok: false })));
});
