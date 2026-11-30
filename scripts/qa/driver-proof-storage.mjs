// Load the real web storage adapter in two browser tabs without a camera,
// server credentials, or an upload. Every response is supplied by this job.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../apps/driver/package.json', import.meta.url));
const ts = require('typescript');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const modules = new Map();
for (const [route, file] of [
  ['/adapter', 'pendingProofStorage.web'], ['/pendingProofTypes', 'pendingProofTypes'], ['/proofImage', 'proofImage'],
]) {
  const src = readFileSync(new URL('../../apps/driver/src/' + file + '.ts', import.meta.url), 'utf8');
  modules.set(route, ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText);
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const origin = 'http://127.0.0.1:8469';
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Driver handoff test</title>' });
    if (!modules.has(url.pathname)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: 'text/javascript', body: modules.get(url.pathname) });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto(origin), second.goto(origin)]);
  const t = Date.now() - 1000;
  async function put(page, timestamp, text) {
    return page.evaluate(async ({ timestamp, text }) => {
      const { putPendingProof } = await import('/adapter');
      const uri = URL.createObjectURL(new Blob([text], { type: 'image/jpeg' }));
      try { return await putPendingProof('driver-a', 'order', { uri, capturedAt: timestamp }); }
      finally { URL.revokeObjectURL(uri); }
    }, { timestamp, text });
  }
  await put(first, t, 'first photo');
  await first.reload();
  const restored = await first.evaluate(async () => {
    const adapter = await import('/adapter');
    const saved = await adapter.getPendingProof('driver-a', 'order');
    const expired = URL.createObjectURL(new Blob([], { type: 'image/jpeg' }));
    URL.revokeObjectURL(expired);
    const retry = await adapter.putPendingProof('driver-a', 'order', { uri: expired, capturedAt: saved.capturedAt });
    return { saved, retriedAt: retry.capturedAt, contents: await (await fetch(saved.uri)).text(), other: await adapter.listPendingProofs('driver-b') };
  });
  assert.equal(restored.contents, 'first photo');
  assert.equal(restored.saved.capturedAt, t);
  assert.equal(restored.retriedAt, t);
  assert.equal(restored.saved.mime, 'image/jpeg');
  assert.deepEqual(restored.other, []);
  await Promise.all([put(second, t + 2, 'retake'), put(first, t + 1, 'superseded')]);
  const latest = await first.evaluate(async t => {
    const adapter = await import('/adapter');
    const saved = await adapter.getPendingProof('driver-a', 'order');
    return { saved, bytes: await (await fetch(saved.uri)).text(), staleAck: await adapter.removePendingProof('driver-a', 'order', t) };
  }, t);
  assert.equal(latest.bytes, 'retake');
  assert.equal(latest.saved.capturedAt, t + 2);
  assert.equal(latest.staleAck, false);
  assert.equal(await second.evaluate(async timestamp =>
    (await import('/adapter')).removePendingProof('driver-a', 'order', timestamp), t + 2), true);
  await first.waitForFunction(async uri => { try { await fetch(uri); return false; } catch { return true; } }, latest.saved.uri);
  await assert.rejects(() => put(second, t, 'delayed'), /already been removed/);
  await second.reload();
  assert.equal(await second.evaluate(async () => (await import('/adapter')).getPendingProof('driver-a', 'order')), null);
  console.log('PASS driver handoff photo survives reload, stays account-scoped, and retires bytes across tabs after a retake.');
} finally {
  await browser.close();
}
