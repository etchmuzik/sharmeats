import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBadging, checkSigner, checkText, checkBundle, fetchDriverApk } from './verify-driver-apk.mjs';

const signer = 'a1'.repeat(32);
const release = { version: '1.1.1', build: 24, minAndroid: '7.0', packageId: 'eg.sharmeats.driver', signerSha256: signer };
const badging = "package: name='eg.sharmeats.driver' versionCode='24' versionName='1.1.1' platformBuildVersionName='16'\nminSdkVersion:'24'\n";
const certs = `Verified using v1 scheme (JAR signing): false\nVerified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate SHA-256 digest: ${signer}\n`;
const ref = 'ilqpsebcfbaoaogimhud';
const jwt = claims => ['{"alg":"HS256","typ":"JWT"}', JSON.stringify(claims), 'x'.repeat(32)].map(p => Buffer.from(p).toString('base64url')).join('.');
const code = `x https://${ref}.supabase.co y ${jwt({ iss: 'supabase', ref, role: 'anon' })} z`;

test('the described driver release passes', () => {
  checkBadging(badging, release);
  checkSigner(certs, release);
  assert.deepEqual(checkText(code), { live: true, anonKeys: 1 });
});
for (const [name, text] of [
  ['customer app', badging.replace('eats.driver', 'eats.customer')],
  ['other version', badging.replace("'1.1.1'", "'1.1.2'")],
  ['other build', badging.replace("versionCode='24'", "versionCode='25'")],
  ['other minimum Android', badging.replace("minSdkVersion:'24'", "minSdkVersion:'26'")],
  ['debug build', badging + 'application-debuggable\n'],
  ['test-only build', badging + "testOnly='-1'\n"],
  ['no output', ''],
]) test('rejects ' + name, () => assert.throws(() => checkBadging(text, release)));
for (const [name, text] of [
  ['another signer', certs.replace(signer, 'b2'.repeat(32))],
  ['two signers', certs + `Signer #2 certificate SHA-256 digest: ${'b2'.repeat(32)}\n`],
  ['old signature only', certs.replace('v2 scheme', 'v1 scheme')],
]) test('rejects ' + name, () => assert.throws(() => checkSigner(text, release)));
for (const [name, text] of [
  ['staging', code + ' https://pyrncwbdavitwbmnnfds.supabase.co'],
  ['a staging key', jwt({ iss: 'supabase', ref: 'pyrncwbdavitwbmnnfds', role: 'anon' })],
  ['a privileged key', jwt({ iss: 'supabase', ref, role: 'service_role' })],
  ['a secret key', 'sb_secret_' + 'Q'.repeat(24)],
  ['a secret key with digits', 'sb_secret_' + 'Qa7'.repeat(8)],
  ['a secret key without digits', 'sb_secret_' + 'Qa'.repeat(11) + '_' + 'Zb'.repeat(4)],
  ['a secret key after the bare prefix', 'sb_secret_setSessionFromStorage ' + 'sb_secret_' + 'Qa7'.repeat(8)],
  ['a private key', '-----BEGIN ' + 'PRIVATE KEY-----\n' + 'Q'.repeat(40)],
]) test('rejects ' + name, () => assert.throws(() => checkText(text)));

// One short entry per literal. The offset table, not a separator, determines
// where each literal ends. Include the same adjacent SDK prefix as the APK.
function hbc(values, wide = false) {
  const strings = values.map(value => Buffer.from(value, wide ? 'utf16le' : 'latin1'));
  const storage = Buffer.concat(strings);
  const header = Buffer.alloc(128 + strings.length * 4);
  Buffer.from('c61fbc03c103191f', 'hex').copy(header);
  header.writeUInt32LE(98, 8);
  header.writeUInt32LE(header.length + storage.length, 32);
  header.writeUInt32LE(strings.length, 52);
  header.writeUInt32LE(storage.length, 60);
  let offset = 0;
  strings.forEach((value, i) => {
    const length = values[i].length;
    assert.ok(length < 255);
    header.writeUInt32LE(length * 2 ** 24 + offset * 2 + Number(wide), 128 + 4 * i);
    offset += value.length;
  });
  return Buffer.concat([header, storage]);
}
const prefix = 'sb_secret_';
const adjacent = 'SomethingUnrelatedInTheStringTable';
test('SDK prefix remains a standalone Hermes literal', () => {
  const data = hbc([prefix, adjacent, code]);
  assert.throws(() => checkText(data.toString('latin1')), /Secret API key/);
  assert.deepEqual(checkBundle(data), { live: true, anonKeys: 1 });
});
test('real literals, UTF-16, plain text and overlapping entries are checked', () => {
  const secret = prefix + 'Q'.repeat(32);
  for (const wide of [false, true]) {
    assert.throws(() => checkBundle(hbc([prefix, adjacent, secret], wide)), /Secret API key/);
    assert.throws(() => checkBundle(hbc([jwt({ iss: 'supabase', ref, role: 'service_role' })], wide)), /Supabase key/);
  }
  assert.throws(() => checkBundle(Buffer.from(secret)), /Secret API key/);
  const overlapping = hbc([prefix, adjacent, 'x']);
  overlapping.writeUInt32LE((prefix.length + adjacent.length) * 2 ** 24, 136);
  assert.throws(() => checkBundle(overlapping), /Secret API key/);
});
test('a new or malformed Hermes layout is never treated as a pass', () => {
  const bad = hbc([prefix]);
  bad.writeUInt32LE(99, 8);
  assert.throws(() => checkBundle(bad), /Unsupported Hermes/);
  bad.writeUInt32LE(98, 8);
  bad.writeUInt32LE(0xffffffff, 128);
  assert.throws(() => checkBundle(bad), /Invalid Hermes/);
  assert.throws(() => checkBundle(bad.subarray(0, 90)), /Invalid Hermes/);
});
test('missing files and redirects cannot publish a download', async t => {
  for (const status of [404, 302]) {
    const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(options.redirect, 'manual');
      assert.equal(url, 'https://sharmeats.online/app/sharm-eats-driver-1.1.1-24.apk');
      return new Response(null, { status });
    });
    await assert.rejects(fetchDriverApk(release), new RegExp('answered ' + status));
    mock.mock.restore();
  }
});
