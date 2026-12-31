import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { signedApi } from './order-decision-browser.mjs';

function connectionLost(error) {
  return error?.name === 'TimeoutError' ||
    ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code);
}

export async function runWithServiceSettings(manager, runBrowser) {
  const venue = { p_restaurant_id: 'e2e10000-0000-4000-8000-000000000001' };
  async function read() {
    try {
      return await manager('rpc/get_restaurant_service_settings', venue);
    } catch (error) {
      if (!connectionLost(error)) throw error;
      await delay(200);
      return manager('rpc/get_restaurant_service_settings', venue);
    }
  }
  const before = await read();
  const unchanged = current => current.paused_until === before.paused_until &&
    isDeepStrictEqual(current.weekly_hours, before.weekly_hours);

  // A child can exit before restoring its synthetic venue. Keep both the
  // browser result and an independent cleanup failure visible to the runner.
  let browserError;
  try {
    await runBrowser();
  } catch (error) {
    browserError = error;
  }
  try {
    const current = await read();
    if (!unchanged(current)) {
      let restored;
      try {
        restored = await manager('rpc/set_restaurant_service_settings', {
          ...venue, p_paused_until: before.paused_until, p_weekly_hours: before.weekly_hours,
          p_expected_revision: current.revision,
        });
      } catch (error) {
        // A lost reply can follow a committed restore. Never replay that write.
        if (!connectionLost(error)) throw error;
        restored = await read();
        if (!unchanged(restored)) throw error;
      }
      assert.ok(unchanged(restored), 'Synthetic kitchen service settings were not restored');
      assert.ok(browserError, 'Customer browser acceptance left its kitchen service settings changed');
    }
  } catch (cleanupError) {
    if (browserError) throw new AggregateError([browserError, cleanupError], 'Signed browser acceptance and kitchen cleanup failed');
    throw cleanupError;
  }
  if (browserError) throw browserError;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
  assert.equal(new URL(fixture.url).origin, 'http://127.0.0.1:54321');
  const manager = await signedApi(fixture, fixture.users.cook);
  await runWithServiceSettings(manager, async () => {
    const child = spawn(process.execPath, ['scripts/qa/order-handoff-browser.mjs'], { stdio: 'inherit' });
    const [code, signal] = await once(child, 'close');
    assert.equal(code, 0, 'Signed browser acceptance failed (' + (signal || code) + ')');
  });
  // Exercise the 1.2.7 backport on the same disposable local stack as the handoff.
  if (process.env.GITHUB_ACTIONS === 'true') {
    const check = spawn(process.execPath, ['scripts/qa/order-tracking-live.mjs'], { stdio: 'inherit' });
    const [code, signal] = await once(check, 'close');
    assert.equal(code, 0, 'Cold-start tracking failed (' + (signal || code) + ')');
  }
}
