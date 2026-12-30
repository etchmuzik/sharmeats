// Offline gate. Prints candidate metadata; never edits the website or signs APKs.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const packageId = 'eg.sharmeats.customer.direct';
const signerSha256 = '86e2a4eea00acaca285fae3268cffbae314cf226df96eaca9d021d3b09cf5daa';
const fail = message => { throw new Error(message); };

export function verifyMetadata(badging, certificates, previous, expectedVersion, expectedBuild) {
  if (!/^\d+\.\d+\.\d+$/.test(expectedVersion) || !Number.isSafeInteger(expectedBuild) || expectedBuild <= 0) {
    fail('An exact marketing version and positive integer build are required');
  }
  if (previous?.packageId !== packageId || previous?.signerSha256 !== signerSha256 ||
      !Number.isSafeInteger(previous.build) || expectedBuild <= previous.build) {
    fail('Existing Direct identity is missing or candidate build is not a strict upgrade');
  }
  const packageLine = badging.match(/^package:.*$/m)?.[0] ?? '';
  const pkg = packageLine.match(/\bname='([^']+)'/)?.[1];
  const ver = packageLine.match(/\bversionName='([^']+)'/)?.[1];
  const code = packageLine.match(/\bversionCode='(\d+)'/)?.[1];
  if (pkg !== packageId || ver !== expectedVersion || Number(code) !== expectedBuild) {
    fail('APK package/version/build does not match the intended Direct release');
  }
  // The published minimum is Android 7.0 (API 24). Raising it needs an explicit
  // compatibility review rather than silently excluding older rider/customer phones.
  const minSdk = badging.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'$/m)?.[1];
  if (minSdk !== '24' || previous.minAndroid !== '7.0') fail('Minimum Android policy changed; review required');
  if (/^application-debuggable\b/m.test(badging)) fail('Debuggable APK rejected');
  if (/^application-testOnly\b/m.test(badging)) fail('Test-only APK rejected');
  const signers = [...certificates.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f\d:]+)\s*$/gim)]
    .map(m => m[1].replaceAll(':', '').toLowerCase());
  if (signers.length !== 1 || signers[0] !== signerSha256) fail('Direct signer mismatch or ambiguous signer identity');
  // Reject v1-only/JAR signing. Android 7+ supports the stronger APK v2/v3 schemes.
  if (!/^Verified using v(?:2|3|3\.1) scheme .*: true$/m.test(certificates)) fail('Modern APK signing scheme not verified');
  return { version: ver, build: expectedBuild, minAndroid: '7.0', packageId, signerSha256 };
}

export async function inspectApk(file, version, build, buildTools) {
  if (!(await stat(file)).isFile() || !file.endsWith('.apk')) fail('Input must be an APK file');
  const previous = JSON.parse(await readFile(new URL('../landing/src/data/android-release.json', import.meta.url), 'utf8')).release;
  const run = (tool, args) => execFileSync(join(buildTools, tool), args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  // apksigner exits nonzero for invalid signatures (including unsigned handoffs).
  const certificates = run('apksigner', ['verify', '--verbose', '--print-certs', file]);
  const badging = run('aapt2', ['dump', 'badging', file]);
  const verified = verifyMetadata(badging, certificates, previous, version, build);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  const { signerSha256, ...fields } = verified;
  return { release: { ...fields, bytes, sha256: hash.digest('hex'), signerSha256 } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file, version, build, buildTools, ...extra] = process.argv.slice(2);
  if (!file || !version || !/^\d+$/.test(build ?? '') || !buildTools || extra.length) {
    console.error('Usage: node scripts/verify-direct-apk.mjs CANDIDATE.apk VERSION BUILD ANDROID_BUILD_TOOLS_DIR');
    process.exitCode = 1;
  } else {
    try {
      const manifest = await inspectApk(resolve(file), version, Number(build), resolve(buildTools));
      console.log(JSON.stringify(manifest, null, 2));
      console.error('APK identity checks passed; physical upgrade, production settings and public checksum still require verification.');
    } catch (error) {
      // Do not print the input path, command invocation or raw tool output.
      console.error('APK verification failed:', error.status != null ? 'Android tool rejected candidate' : error.message);
      process.exitCode = 1;
    }
  }
}
