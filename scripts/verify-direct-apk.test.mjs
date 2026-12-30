import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMetadata } from './verify-direct-apk.mjs';
const signer = '86e2a4eea00acaca285fae3268cffbae314cf226df96eaca9d021d3b09cf5daa';
const previous = { packageId: 'eg.sharmeats.customer.direct', signerSha256: signer, build: 3, minAndroid: '7.0' };
const good = "package: name='eg.sharmeats.customer.direct' versionCode='5' versionName='1.2.6'\nminSdkVersion:'24'\n";
const cert = 'Verified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate SHA-256 digest: ' + signer + '\n';
const check = (badging = good, certificates = cert, prior = previous, v = '1.2.6', b = 5) =>
  verifyMetadata(badging, certificates, prior, v, b);
test('exact higher signed Direct APK identity passes', () => assert.deepEqual(check(), {
  version: '1.2.6', build: 5, minAndroid: '7.0', packageId: previous.packageId, signerSha256: signer,
}));
for (const [name, changed] of [
  ['Play package', good.replace('customer.direct', 'customer')],
  ['wrong version', good.replace('1.2.6', '1.2.5')],
  ['wrong build', good.replace("versionCode='5'", "versionCode='4'")],
  ['minimum SDK drift', good.replace("'24'", "'26'")],
  ['debuggable', good + 'application-debuggable\n'],
  ['test-only', good + 'application-testOnly\n'],
  ['badging unavailable', ''],
]) test('reject ' + name, () => assert.throws(() => check(changed)));
test('legacy SDK badging field accepted', () => assert.equal(check(good.replace('minSdkVersion', 'sdkVersion')).minAndroid, '7.0'));
test('reject unsigned artifacts', () => assert.throws(() => check(good, '')));
test('reject certificate mismatch', () => assert.throws(() => check(good, cert.replace(signer, 'a'.repeat(64)))));
test('reject multiple signers', () => assert.throws(() => check(good, cert + cert.replace('#1', '#2'))));
test('reject weak-only signature', () => assert.throws(() => check(good, cert.replace('v2 scheme', 'v1 scheme'))));
test('reject rollback and same build', () => {
  for (const build of [5, 6]) assert.throws(() => check(good, cert, { ...previous, build }));
});
test('reject reference manifest identity drift', () => {
  assert.throws(() => check(good, cert, { ...previous, packageId: 'eg.sharmeats.customer' }));
  assert.throws(() => check(good, cert, { ...previous, signerSha256: 'a'.repeat(64) }));
});
