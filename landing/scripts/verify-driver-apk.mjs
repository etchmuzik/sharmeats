// Is the driver APK on our own site the file the manifest describes, signed by
// us, built for release, and pointed at the live service? Downloads the hosted
// copy; changes nothing. Needs unzip and the Android build tools (aapt2,
// apksigner), which GitHub's Ubuntu runners have.
//   node scripts/verify-driver-apk.mjs [local.apk]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const LIVE_REF = 'ilqpsebcfbaoaogimhud';
const SDK = { '7.0': 24, '7.1': 25, '8.0': 26, '8.1': 27, '9': 28, '10': 29, '11': 30, '12': 31 };
const fail = message => { throw new Error(message); };

export function checkBadging(badging, release) {
  const line = badging.match(/^package:.*$/m)?.[0] ?? '';
  const field = name => line.match(new RegExp(`\\b${name}='([^']*)'`))?.[1];
  if (field('name') !== 'eg.sharmeats.driver' || release.packageId !== 'eg.sharmeats.driver') fail('Not the driver app: ' + field('name'));
  if (field('versionName') !== release.version) fail('Version is ' + field('versionName'));
  if (field('versionCode') !== String(release.build)) fail('Build is ' + field('versionCode'));
  if (/^application-debuggable\b/m.test(badging)) fail('Debug build');
  if (/^application-testOnly\b/m.test(badging) || /\btestOnly='-1'/.test(badging)) fail('Test-only build');
  const min = Number(badging.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m)?.[1]);
  if (!min || min !== SDK[release.minAndroid]) fail(`minSdk ${min} is not Android ${release.minAndroid}`);
}

export function checkSigner(output, release) {
  const signers = new Set([...output.matchAll(/certificate SHA-256 digest: ([a-f\d]{64})/gi)].map(m => m[1].toLowerCase()));
  if (signers.size !== 1 || !signers.has(release.signerSha256)) fail('Signer is ' + ([...signers].join(', ') || 'missing'));
  if (!/^Verified using v(?:2|3|3\.1) scheme .*: true$/m.test(output)) fail('No modern signature');
}

// Never prints a match: this runs in public logs.
export function checkText(text) {
  if (/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{20}/.test(text)) fail('Private key inside');
  // supabase-js itself holds the bare prefix 'sb_secret_', and the compiled app
  // packs its strings together, so plain words can follow it. A real key is
  // random: it has a digit, or the 22 + 8 characters Supabase issues.
  const secret = [...text.matchAll(/sb_secret_[\w-]{16,40}|sk_live_\w{16,40}|\bsbp_[a-f\d]{40}/g)].map(m => m[0])
    .find(found => !found.startsWith('sb_secret_') || /\d/.test(found) || /^sb_secret_[\w-]{22}_[\w-]{8}/.test(found));
  if (secret) fail('Secret API key inside, shaped ' + secret.replace(/^(sb_secret_|sk_live_|sbp_)(.*)$/, (_, prefix, rest) =>
    prefix + rest.replace(/[a-z]/g, 'a').replace(/[A-Z]/g, 'A').replace(/\d/g, '9')));
  if (/"private_key_id"\s*:/.test(text)) fail('Service account inside');
  const refs = new Set([...text.matchAll(/https:\/\/([a-z\d]{20})\.supabase\.co/g)].map(m => m[1]));
  const jwts = [];
  for (const [, payload] of text.matchAll(/eyJ[\w-]{10,}\.(eyJ[\w-]{10,})\.[\w-]{20,}/g)) {
    try { jwts.push(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))); } catch { /* not a token */ }
  }
  for (const claims of jwts) {
    if (claims.iss === 'supabase' && (claims.role !== 'anon' || claims.ref !== LIVE_REF)) fail(`Supabase key: role ${claims.role}, project ${claims.ref}`);
    if (claims.role === 'service_role') fail('Privileged key inside');
  }
  for (const ref of refs) if (ref !== LIVE_REF) fail('Points at another project: ' + ref);
  return { live: refs.has(LIVE_REF), anonKeys: jwts.filter(c => c.role === 'anon').length };
}

function buildTools() {
  const root = join(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || fail('ANDROID_HOME is not set'), 'build-tools');
  const version = readdirSync(root).filter(v => existsSync(join(root, v, 'apksigner')))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) ?? fail('No Android build tools');
  return join(root, version);
}

async function main(localFile) {
  const { release } = JSON.parse(await readFile(new URL('../src/data/driver-android-release.json', import.meta.url), 'utf8'));
  if (!release) { console.log('No driver APK is offered. Nothing to check.'); return; }
  const work = await mkdtemp(join(tmpdir(), 'driver-apk-'));
  try {
    let file = localFile && resolve(localFile);
    if (!file) {
      const url = `https://sharmeats.online/app/sharm-eats-driver-${release.version}-${release.build}.apk`;
      const get = () => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(300_000) });
      const response = await get().catch(() => get()); // shared hosting drops a connection now and then
      if (response.status !== 200) fail(`${url} answered ${response.status}`);
      file = join(work, 'driver.apk');
      await writeFile(file, response.body);
    }
    const bytes = await readFile(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== release.sha256) fail(`SHA-256 is ${digest}`);
    if (bytes.length !== release.bytes) fail(`Size is ${bytes.length}`);
    console.log(`Hash and size match: ${bytes.length} bytes`);

    const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const tools = buildTools();
    const badging = run(join(tools, 'aapt2'), ['dump', 'badging', file]);
    checkBadging(badging, release);
    console.log(badging.split('\n').filter(l => /^(package|minSdkVersion|sdkVersion|targetSdkVersion|uses-permission|native-code)/.test(l)).join('\n'));
    checkSigner(run(join(tools, 'apksigner'), ['verify', '--verbose', '--print-certs', file]), release);
    console.log('Release build with one matching signer');
    const manifest = run(join(tools, 'aapt2'), ['dump', 'xmltree', '--file', 'AndroidManifest.xml', file]);
    const updates = manifest.match(/expo\.modules\.updates\.ENABLED"[\s\S]{0,300}?android:value[^=]*=(\S+)/)?.[1];
    console.log('Over-the-air updates enabled:', updates ?? 'not stated');

    const tree = join(work, 'tree');
    execFileSync('unzip', ['-q', '-o', file, '-d', tree]);
    let app;
    for (const entry of await readdir(tree, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      let found;
      try { found = checkText((await readFile(path)).toString('latin1')); }
      catch (error) { fail(`${error.message} (${path.slice(tree.length + 1)})`); }
      if (path === join(tree, 'assets', 'index.android.bundle')) app = found;
    }
    if (!app?.live) fail('The app code does not point at the live service');
    console.log(`Live service only, no privileged key or private key found (${app.anonKeys} public key)`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv[2]).catch(error => { console.error('Driver APK rejected:', error.message, error.cause?.code ?? error.cause?.message ?? ''); process.exitCode = 1; });
}
