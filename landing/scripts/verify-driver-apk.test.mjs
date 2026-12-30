import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBadging, checkSigner, checkText } from './verify-driver-apk.mjs';

const signer = 'a1'.repeat(32);
const release = { version: '1.1.1', build: 24, minAndroid: '7.0', packageId: 'eg.sharmeats.driver', signerSha256: signer };
const badging = "package: name='eg.sharmeats.driver' versionCode='24' versionName='1.1.1' platformBuildVersionName='16'\nminSdkVersion:'24'\n";
const certs = `Verified using v1 scheme (JAR signing): false\nVerified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate SHA-256 digest: ${signer}\n`;
const ref = 'ilqpsebcfbaoaogimhud';
const jwt = claims => ['{"alg":"HS256","typ":"JWT"}', JSON.stringify(claims), 'x'.repeat(32)].map(p => Buffer.from(p).toString('base64url')).join('.');
const code = `x https://${ref}.supabase.co y ${jwt({ iss: 'supabase', ref, role: 'anon' })} z`;

test('the bare key prefix in supabase-js is not a key', () => {
  assert.equal(checkText(code + ' sb_secret_connectAnimatedNodeToView').live, true);
});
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
  ['a secret key', 'sb_secret_' + 'Qa7'.repeat(8)],
  ['a secret key without digits', 'sb_secret_' + 'Qa'.repeat(11) + '_' + 'Zb'.repeat(4)],
  ['a secret key after the bare prefix', 'sb_secret_setSessionFromStorage ' + 'sb_secret_' + 'Qa7'.repeat(8)],
  ['a private key', '-----BEGIN ' + 'PRIVATE KEY-----\n' + 'Q'.repeat(40)],
]) test('rejects ' + name, () => assert.throws(() => checkText(text)));
