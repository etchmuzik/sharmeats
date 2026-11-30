import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { signedApi } from './order-decision-browser.mjs';

export async function runWithServiceSettings(manager, runBrowser) {
  const venue = { p_restaurant_id: 'e2e10000-0000-4000-8000-000000000001' };
  const read = () => manager('rpc/get_restaurant_service_settings', venue);
  const before = await read();
  // The browser runs in its own process. Even an unhandled rejection there
  // cannot strand this shared staging kitchen in a paused service window.
  let finished = false;
  try {
    await runBrowser();
    finished = true;
  } finally {
    const current = await read();
    if (current.paused_until !== before.paused_until || !isDeepStrictEqual(current.weekly_hours, before.weekly_hours)) {
      const restored = await manager('rpc/set_restaurant_service_settings', {
        ...venue, p_paused_until: before.paused_until, p_weekly_hours: before.weekly_hours,
        p_expected_revision: current.revision,
      });
      assert.deepEqual(restored.weekly_hours, before.weekly_hours);
      assert.equal(restored.paused_until, before.paused_until);
      // When a passing scenario leaked its settings, fail that stage as well.
      assert.ok(!finished, 'Customer browser acceptance left its kitchen service settings changed');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
  assert.equal(new URL(fixture.url).origin, 'http://127.0.0.1:54321');
  const manager = await signedApi(fixture, fixture.users.cook);
  await runWithServiceSettings(manager, () => {
    const child = spawnSync(process.execPath, ['scripts/qa/order-handoff-browser.mjs'], { stdio: 'inherit' });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Signed browser acceptance failed');
  });
}
