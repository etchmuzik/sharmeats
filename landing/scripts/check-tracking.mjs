// Check the files a visitor will actually receive, independent of build-time env.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { endpoint, fixtureEndpoint, fixtureKey, isPublicKey, usingTrackingFixture } from './tracking-config.mjs';

const read = path => readFile(new URL('../out' + path, import.meta.url), 'utf8');
const html = await read('/track/index.html');
const chunks = Array.from(html.matchAll(/<script\b[^>]*\bsrc="(\/_next\/static\/chunks\/[^"]+\.js)"/g),
  match => read(decodeURIComponent(match[1])));
const js = (await Promise.all(chunks)).join('\n');

assert(js.includes('get_shared_order'), 'Missing order tracking lookup');
assert(!js.includes('sb_secret_'), 'Unexpected private key in tracking bundle');

const keys = js.match(/\bsb_publishable_[\w-]{20,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g) ?? [];
assert(keys.length > 0, 'Missing public tracking key');
if (usingTrackingFixture()) {
  assert(js.includes(fixtureEndpoint), 'Missing isolated CI tracking endpoint');
  assert(!js.includes(endpoint), 'Unexpected production tracking backend in CI artifact');
  assert(keys.every(key => key === fixtureKey), 'Unexpected tracking key in CI artifact');
  console.log('✓ Shared tracking export has only the isolated CI backend and synthetic key');
} else {
  assert(js.includes(endpoint), 'Missing Sharm Eats tracking backend');
  assert(!js.includes(fixtureEndpoint) && !js.includes(fixtureKey), 'CI tracking fixture leaked into production export');
  assert(keys.every(isPublicKey), 'Expected a public tracking key for Sharm Eats');
  console.log('✓ Shared tracking export has the production backend and public browser key');
}
