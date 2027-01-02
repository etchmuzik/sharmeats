// Run after the static export, or with --live after publishing to Hostinger.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const local = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const { release } = JSON.parse(await local('src/data/android-release.json'));
const { release: driverRelease } = JSON.parse(await local('src/data/driver-android-release.json'));
const live = process.argv.includes('--live');
const customerIos = 'https://apps.apple.com/app/sharm-eats/id6776864451';
// This versioned SVG was independently scanned at both homepage display sizes.
// It encodes https://sharmeats.com/go/ios/ so Apple can select the storefront.
const customerQr = '/app-store/qr-ios-global-v2.svg';
const customerQrSha256 = '41765455f110a84f50ca85b848a044f3c75351ceb2d9fd3129d4984be550b390';
const locales = ['en', 'ar', 'ru', 'it', 'de'];
const localeRoot = lang => lang === 'en' ? '/' : '/' + lang + '/';
const appMetadataPages = new Set(['/privacy/', ...locales.map(localeRoot)]);
const apk = release && `/app/sharm-eats-${release.version}-${release.build}.apk`;

if (!live) {
  // Only one layout is rendered by the static export. Check the alternate too.
  for (const component of ['story/StoryHome', 'search/HomePlatformLink']) {
    const source = await local('src/components/' + component + '.tsx');
    assert.ok(source.includes(`src="${customerQr}"`), component + ' iPhone QR');
    assert.ok(!source.includes('/app-store/qr.svg'), component + ' retired Egypt QR');
  }
  const rules = await local('out/.htaccess');
  const fallback = await local('out/go/ios/index.html');
  const redirects = rules.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('RewriteRule ^go/ios/'));
  assert.deepEqual(redirects, [`RewriteRule ^go/ios/$ ${customerIos} [R=302,L,QSD]`], 'customer iOS redirect');
  assert.ok(fallback.includes(`href="${customerIos}"`), 'country-neutral iOS fallback');
}

async function get(path) {
  const response = await fetch('https://sharmeats.com' + path, {
    redirect: 'error', signal: AbortSignal.timeout(180_000),
  });
  assert.equal(response.status, 200, path);
  return response;
}

async function page(path) {
  const html = live ? await (await get(path)).text() : await local('out' + path + 'index.html');
  if (appMetadataPages.has(path)) {
    const schema = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]
      .flatMap(match => JSON.parse(match[1])['@graph'] ?? []);
    const ios = schema.filter(app => app.operatingSystem === 'iOS' && app.name === 'Sharm Eats');
    assert.deepEqual(ios.map(app => app.installUrl), [customerIos], path + ' customer iOS metadata');
  }
  // Inspect actual HTML links, never the serialized React props.
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
}

const qrBytes = live
  ? Buffer.from(await (await get(customerQr)).arrayBuffer())
  : await readFile(new URL('../out' + customerQr, import.meta.url));
assert.equal(createHash('sha256').update(qrBytes).digest('hex'), customerQrSha256, 'iPhone QR artwork');

const whatsappIntents = ['availability', 'order', 'partner', 'rider', 'signin'];
const testedWhatsAppMessages = new Set();

// The document layout and localized home pages emit separate app metadata.
await page('/privacy/');
for (const lang of locales) {
  const root = localeRoot(lang);
  const { order } = JSON.parse(await local(`src/components/search/copy/${lang}.json`));
  const [home, menu, guide, cook] = await Promise.all(
    [root, root + 'restaurants/', root + 'order/', root + 'cook/'].map(page),
  );
  const qrImages = [...home.matchAll(/<img\b[^>]*\bsrc="(\/app-store\/qr[^"]*)"/gi)];
  assert.deepEqual(qrImages.map(match => match[1]), [customerQr], lang + ' iPhone QR');
  for (const html of [home, menu, guide, cook]) {
    assert.ok(html.includes(`href="/go/ios/?lang=${lang}&amp;from=`), lang + ' iPhone link');
    assert.doesNotMatch(html, /href="[^"]*play\.google\.com/i);
  }
  assert.ok(home.includes(`href="https://merchant.sharmeats.online/signup/?lang=${lang === 'ar' ? 'ar' : 'en'}"`), lang + ' partner signup');
  assert.match(home, /href="\/partner-terms\/"/);
  assert.match(home, /href="mailto:support@sharmeats\.online"/, lang + ' support email fallback');
  const partnersPanel = home.match(/<dialog\b[^>]*\bid="partners"[^>]*>[\s\S]*?<\/dialog>/)?.[0] ?? '';
  const infoPanel = home.match(/<dialog\b[^>]*\bid="info"[^>]*>[\s\S]*?<\/dialog>/)?.[0] ?? '';
  assert.ok(partnersPanel.includes(`href="/drive/?lang=${lang === 'ar' ? 'ar' : 'en'}"`), lang + ' rider application link');
  assert.ok(partnersPanel.includes(`href="${root}cook/"`), lang + ' cook application guide');
  assert.ok(cook.includes('href="#apply"') && cook.includes('id="apply"'), lang + ' cook steps');
  assert.equal(cook.includes(`href="${root}order/#android"`), !!release, lang + ' cook Android link');
  const customer = JSON.parse(await local(`../apps/customer/src/i18n/locales/${lang}.json`));
  for (const key of ['kitchens.meals', 'kitchens.chef', 'kitchens.customer.provider', 'kitchens.provider.apply']) {
    assert.ok(customer[key] && cook.includes(customer[key]), lang + ' cook guide needs current app label ' + key);
  }
  assert.match(partnersPanel, /data-whatsapp-intent="partner"/, lang + ' merchant help in partners dialog');
  assert.match(home, /<dialog\b[^>]*\bid="areas"[^>]*>(?:(?!<\/dialog>)[\s\S])*data-whatsapp-intent="availability"/, lang + ' area availability help');
  assert.match(partnersPanel, /data-whatsapp-intent="rider"/, lang + ' rider help link in partners dialog');
  assert.match(infoPanel, /data-whatsapp-intent="order"/, lang + ' order link in info dialog');
  assert.match(infoPanel, /data-whatsapp-intent="signin"/, lang + ' sign-in link in info dialog');
  const waLinks = [...home.matchAll(/<a\b[^>]*\bdata-whatsapp-intent="([^"]+)"[^>]*>/g)];
  assert.deepEqual(waLinks.map(match => match[1]).sort(), whatsappIntents, lang + ' WhatsApp intents');
  for (const [anchor, intent] of waLinks) {
    const href = anchor.match(/\bhref="([^"]+)"/)?.[1];
    assert.ok(href, lang + ' ' + intent + ' href');
    const link = new URL(href);
    assert.equal(link.origin + link.pathname, 'https://wa.me/201116331112', lang + ' ' + intent + ' account');
    assert.deepEqual([...link.searchParams.keys()], ['text'], lang + ' ' + intent + ' prefill only');
    assert.equal(link.hash, '');
    const message = link.searchParams.get('text');
    assert.ok(message?.trim(), lang + ' ' + intent + ' message');
    assert.doesNotMatch(message, /\d/, lang + ' ' + intent + ' contains numbers');
    assert.ok(!testedWhatsAppMessages.has(message), lang + ' ' + intent + ' duplicate prefill');
    testedWhatsAppMessages.add(message);
  }
  // The app links and localised fallback must be usable before the live check.
  for (const html of [home, guide]) {
    assert.equal((html.match(/data-restaurant-status=/g) ?? []).length, 2, lang + ' download notices');
    assert.match(html, /role="status" data-restaurant-status=""[^>]*>[^<]+</, lang + ' static guidance');
  }
  assert.match(guide, /id="android"/);
  if (release) assert.match(guide, /id="android"[\s\S]*?data-restaurant-status=[\s\S]*?data-customer-download="android"/);
  const links = Array.from(guide.matchAll(/href="([^"]+\.apk)"/g), match => match[1]);
  assert.deepEqual(links, apk ? [apk] : [], lang + ' APK');
  assert.equal(guide.includes(order.androidHelp), !release, lang + ' menu fallback');
  for (const html of [home, menu]) {
    assert.equal(html.includes(`href="${root}order/#android"`), !!release, lang + ' Android link');
  }
  if (release) {
    for (const text of [order.android.summary, order.android.download, ...order.android.steps, release.sha256, release.signerSha256, release.packageId]) {
      assert.ok(guide.includes(text), lang + ' missing ' + text);
    }
  }
  console.log(`${lang} · iPhone, WhatsApp, partners and ${apk ?? 'menu fallback'} OK`);
}

const drive = await page('/drive/');
assert.match(drive, /id="driver-downloads"/);
assert.match(drive, /href="#driver-downloads"/);
const driverIos = drive.match(/<a\b[^>]*data-driver-download="ios"[^>]*>/)?.[0] ?? '';
assert.match(driverIos, /href="https:\/\/apps\.apple\.com\/eg\/app\/sharm-eats-driver\/id6777379638"/);
const driverApk = driverRelease && `/app/sharm-eats-driver-${driverRelease.version}-${driverRelease.build}.apk`;
const driverApks = Array.from(drive.matchAll(/href="([^"]+\.apk[^"]*)"/g), match => match[1]);
assert.deepEqual(driverApks, driverApk ? [driverApk] : [], 'driver APK');
assert.equal(/data-driver-download="android-help"/.test(drive), !driverRelease, 'WhatsApp only while no driver APK is offered');
if (driverRelease) for (const text of [driverRelease.sha256, driverRelease.signerSha256, driverRelease.packageId]) {
  assert.ok(drive.includes(text), 'driver page missing ' + text);
}
assert.match(drive, /Installing the Driver app does not give you delivery access/);
assert.doesNotMatch(drive, /href="[^"]*(?:expo\.dev|play\.google\.com|testflight\.apple\.com|6776864451)/i);
console.log(`Driver app download: exact iOS listing, ${driverApk ?? 'Android assistance'}, no customer or test artifact links OK`);

for (const [path, expected] of live ? [[apk, release], [driverApk, driverRelease]] : []) {
  if (!path) continue;
  const response = await get(path);
  assert.match(response.headers.get('content-type') ?? '', /^application\/vnd\.android\.package-archive\b/i);
  assert.match(response.headers.get('content-disposition') ?? '', /^attachment\b/i);
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    digest.update(chunk);
  }
  assert.equal(bytes, expected.bytes);
  assert.equal(digest.digest('hex'), expected.sha256);
  console.log(`${path} · MIME type, attachment, ${bytes} bytes and SHA-256 verified`);
}
