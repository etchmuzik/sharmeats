import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpoint, fixtureEndpoint, fixtureKey, isPublicKey, trackingConfig } from './tracking-config.mjs';

test('tracking config isolates the CI fixture and preserves strict production validation', async (t) => {
  const names = ['CI', 'SHARMEATS_TRACKING_CI_FIXTURE', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'];
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (previous[i] === undefined) delete process.env[name];
    else process.env[name] = previous[i];
  }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Network forbidden in config test');
  });
  Object.assign(process.env, {
    CI: 'true',
    SHARMEATS_TRACKING_CI_FIXTURE: '1',
    NEXT_PUBLIC_SUPABASE_URL: 'https://placeholder.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'placeholder-anon-key',
  });
  const fixture = { NEXT_PUBLIC_SUPABASE_URL: fixtureEndpoint, NEXT_PUBLIC_SUPABASE_ANON_KEY: fixtureKey };
  assert.deepEqual(await trackingConfig(), fixture);
  Object.assign(process.env, fixture);
  assert.deepEqual(await trackingConfig(), fixture, 'Next config reload inherits the resolved fixture');
  assert.equal(isPublicKey(fixtureKey), false);
  process.env.CI = 'false';
  await assert.rejects(trackingConfig(), /only allowed in CI/);
  process.env.CI = 'true';
  process.env.NEXT_PUBLIC_SUPABASE_URL = endpoint;
  await assert.rejects(trackingConfig(), /requires the CI placeholder/);
  delete process.env.SHARMEATS_TRACKING_CI_FIXTURE;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = fixtureKey;
  await assert.rejects(trackingConfig(), /public browser key/);
  const browserKey = 'sb_publishable_tracking_test_example_not_a_real_key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = browserKey;
  assert.deepEqual(await trackingConfig(), {
    NEXT_PUBLIC_SUPABASE_URL: endpoint, NEXT_PUBLIC_SUPABASE_ANON_KEY: browserKey,
  });
  assert.equal(fetch.mock.callCount(), 0);
});
