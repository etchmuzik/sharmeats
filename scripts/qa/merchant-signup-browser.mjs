// Join as a restaurant on a phone, the way an owner would: create the account,
// sign in, say the restaurant is not listed, set the location every way the
// page offers, apply, and send a document. Half the journeys run with business
// papers switched off, and go on to add one from the open dashboard. Runs the
// production export of merchant-web against a stubbed API, so it needs no
// database and touches no real account.
//
//   node scripts/qa/merchant-signup-browser.mjs   (after merchant-web's build:export)
//
// SIGNUP_SCREENS=<dir> keeps screenshots. REAL_TILES=1 uses the real street map.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { chromium, webkit, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const root = fileURLToPath(new URL('../../apps/merchant-web/out', import.meta.url));
const screens = process.env.SIGNUP_SCREENS;
if (screens) mkdirSync(screens, { recursive: true });
const port = 3911;
const origin = `http://localhost:${port}`;
const door = { lat: 27.861, lng: 34.301 };
const tile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQaSgQT45iAGIgCwAZoAPRWv9bCgAAAABJRU5ErkJggg==', 'base64');

const copy = {
  en: { signIn: 'Sign in', notListed: "My restaurant isn't listed", name: 'Restaurant name', phone: 'Contact phone (+20…)',
    next: 'Continue', area: 'Area', address: 'Address', here: /use my location/, find: 'Show', box: /paste a Google Maps link/,
    pinHere: 'Put the pin here', pinSet: /Pin set/, blocked: /not sharing its location/, outside: /outside Sharm/, close: /This is close/, notLink: /not a Google Maps link/,
    noTiles: /map picture did not load/, blind: /map picture is not showing/, dragFirst: /Drag the map until the pin is on your restaurant first/, wallet: 'Mobile wallet', walletNo: 'Wallet number (+20…)', holder: 'Account holder name',
    submit: 'Submit application', later: 'Map pin still to add', set: 'Map pin set', addPin: 'Put your restaurant on the map', create: 'Create account', confirm: /Confirm your email using the link/, goSignIn: 'Continue to sign in',
    payLater: 'Add later', taxCard: 'Tax card', upload: 'Upload', badFile: /cannot be used/, reviewing: /under review/, papersNow: /Business documents \(/, papersLater: 'Business papers can come later', papersCard: 'Business papers', askPapers: /document photo/, licence: 'Food licence',
    save: 'Save the location', saved: 'Location saved.', needed: /Add your address/, steps: 'Your next steps', allIn: 'Everything is in. It is our turn now.', dishes: 'Add dishes yourself', skip: 'Skip for now', choose: 'Choose photos or a PDF', got: n => `${n} received`, dropped: /No connection/, summary: n => `Menu files: ${n}`, haveMenu: 'We have your menu', section: 'Add section', back: 'Back to your application' },
  ar: { signIn: 'تسجيل الدخول', notListed: 'مطعمي غير موجود', name: 'اسم المطعم', phone: 'رقم التواصل (‎+20…)',
    next: 'متابعة', area: 'المنطقة', address: 'العنوان', here: /استخدم موقعي/, find: 'عرض', box: /الصق رابط خرائط جوجل/,
    pinHere: 'ضع الدبوس هنا', pinSet: /تم وضع الدبوس\. اسحب/, blocked: /يمنع هذه الصفحة/, outside: /خارج شرم الشيخ/, close: /هذا المكان قريب/, notLink: /ليس رابط خرائط جوجل/,
    noTiles: /لم تظهر صورة الخريطة/, blind: /صورة الخريطة لا تظهر/, dragFirst: /اسحب الخريطة أولًا/, wallet: 'محفظة موبايل', walletNo: 'رقم المحفظة (‎+20…)', holder: 'اسم صاحب الحساب',
    submit: 'إرسال الطلب', later: 'الدبوس على الخريطة لم يُضف بعد', set: 'تم وضع الدبوس على الخريطة', addPin: 'ضع مطعمك على الخريطة', create: 'إنشاء حساب', confirm: /افتح رابط تأكيد البريد/, goSignIn: 'متابعة لتسجيل الدخول',
    payLater: 'أضفها لاحقًا', taxCard: 'البطاقة الضريبية', upload: 'رفع', badFile: /لا يمكن استخدام هذا الملف/, reviewing: /قيد المراجعة/, papersNow: /مستندات المطعم \(/, papersLater: 'مستندات المطعم يمكن إضافتها لاحقًا', papersCard: 'مستندات المطعم', askPapers: /إرسال صور المستندات/, licence: 'رخصة تشغيل / سلامة الغذاء',
    save: 'حفظ الموقع', saved: 'تم حفظ الموقع.', needed: /اكتب عنوان المطعم/, steps: 'خطواتك التالية', allIn: 'وصلنا كل شيء. الدور علينا الآن.', dishes: 'أضف الأصناف بنفسك', skip: 'تخطَّ الآن', choose: 'اختر صورًا أو ملف PDF', got: n => `تم استلام ${n}`, dropped: /لا يوجد اتصال/, summary: n => `ملفات القائمة: ${n}`, haveMenu: 'وصلتنا قائمتك', section: 'إضافة قسم', back: 'الرجوع إلى طلبك' },
};

function zoneRow(id, name_en, name_ar, lat, lng) {
  const point = Buffer.alloc(16);
  point.writeDoubleLE(lng, 0);
  point.writeDoubleLE(lat, 8);
  return { id, name_en, name_ar, centroid: '0101000020E6100000' + point.toString('hex').toUpperCase() };
}

const pinLaterFixture = state => state.applied?.p_payout_method === '';

/** The few API answers this journey needs, and a record of what the page sent. */
async function stubApi(context, state) {
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.invalid', app_metadata: {}, user_metadata: {} };
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: user.id, exp: expires, role: 'authenticated' })}.x`,
    refresh_token: 'fixture', token_type: 'bearer', expires_in: 3600, expires_at: expires, user };
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,x-upsert,tus-resumable,upload-length,upload-metadata,upload-offset,accept-profile,content-profile,prefer,x-supabase-api-version,x-retry-count',
    'access-control-allow-methods': 'GET,POST,PATCH,HEAD,DELETE,OPTIONS', 'access-control-expose-headers': 'location,upload-offset' };
  await context.route(url => url.hostname === 'placeholder.supabase.co', async route => {
    const request = route.request(), url = new URL(request.url());
    const reply = (body, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = () => JSON.parse(request.postData() || '{}');
    switch (url.pathname) {
      case '/auth/v1/token': return reply(session);
      case '/auth/v1/user': return reply(user);
      case '/rest/v1/rpc/my_restaurant_claim': case '/rest/v1/rpc/list_claimable_restaurants': return reply([]);
      case '/auth/v1/signup': state.signedUp = body(); return reply({ ...user, confirmation_sent_at: new Date().toISOString(), identities: [{ id: user.id }] });
      case '/rest/v1/rpc/my_kyc_documents': return reply(state.documents);
      case '/rest/v1/kyc_documents':
        state.documents.push({ id: 'd1', doc_type: body().doc_type, status: 'pending', review_note: null, created_at: new Date().toISOString() });
        return reply(null, 201);
      case '/rest/v1/zones': return reply([zoneRow('hadaba', 'Hadaba', 'الهضبة', 27.856, 34.305), zoneRow('naama', 'Naama Bay', 'خليج نعمة', 27.9133, 34.3267)]);
      case '/functions/v1/find-place': {
        const ask = body();
        state.asked.push(ask);
        return reply({ url: `https://www.google.com/maps/place/Fixture/data=!3d${door.lat}!4d${door.lng}` });
      }
      case '/rest/v1/rpc/apply_as_restaurant': state.applied = body(); return reply('00000000-0000-4000-8000-0000000000aa');
      case '/rest/v1/rpc/partner_onboarding_checklist': return reply({ terms_accepted: true, payout_ready: !pinLaterFixture(state), priced_items: 0, location_set: state.pinned, docs_required: state.papersNeeded });
      case '/rest/v1/rpc/set_restaurant_location': state.saved = body(); state.pinned = true; return reply(null);
      case '/rest/v1/rpc/my_menu_files': return reply(state.menuFiles);
      case '/rest/v1/platform_settings':
        // The upload-only journey runs with reading off. menu-upload-stack tests it on.
        assert.equal(request.method(), 'GET');
        assert.equal(url.searchParams.get('key'), 'eq.menu_reading');
        return reply([{ value: false }]);
      case '/functions/v1/menu-files': {
        const { path, name } = body();
        state.menuFiles.push({ id: `m${state.menuFiles.length + 1}`, file_name: name, kind: path.endsWith('.pdf') ? 'pdf' : 'photo', storage_path: path, created_at: new Date().toISOString(), used: false });
        return reply({ id: 'm' });
      }
      case '/storage/v1/object/list/menu-files': return reply([]);
      case '/storage/v1/object/sign/menu-files': return reply(body().paths.map(path => ({ path, signedURL: `/object/sign/menu-files/${path}?token=x`, error: null })));
      case '/storage/v1/upload/resumable': {
        const meta = Object.fromEntries(request.headers()['upload-metadata'].split(',').map(pair => pair.split(' ')).map(([key, value]) => [key, Buffer.from(value, 'base64').toString()]));
        state.menuUploads.push({ ...meta, size: Number(request.headers()['upload-length']), have: 0 });
        return route.fulfill({ status: 201, headers: { ...headers, location: `${url.origin}/storage/v1/upload/resumable/${state.menuUploads.length - 1}` } });
      }
      case '/rest/v1/menu_sections': case '/rest/v1/menu_items':
        return route.fulfill({ status: 200, contentType: 'application/json', body: '[]',
          headers: { ...headers, 'content-range': '*/0', 'access-control-expose-headers': 'content-range' } });
      case '/rest/v1/restaurants': return reply({ onboarding_status: state.approved ? 'approved' : 'submitted' });
      case '/rest/v1/merchant_staff': {
        if (!state.applied) return reply([]);
        const row = { restaurant_id: '00000000-0000-4000-8000-0000000000aa', staff_role: 'owner',
          restaurants: { name: 'Fixture Grill', is_open: false, is_active: state.approved, onboarding_status: state.approved ? 'approved' : 'submitted', onboarding_rejection_reason: null } };
        return reply(request.headers().accept?.includes('vnd.pgrst.object') ? row : [row]);
      }
      default:
        if (url.pathname.startsWith('/storage/v1/upload/resumable/')) {
          const upload = state.menuUploads[Number(url.pathname.split('/').pop())];
          if (request.method() === 'PATCH') {
            // The line drops once, halfway through the first file.
            if (state.menuDrops-- > 0) return route.abort('connectionreset');
            assert.equal(Number(request.headers()['upload-offset']), upload.have);
            upload.have = upload.size; // Every test file fits in one step.
          }
          return route.fulfill({ status: request.method() === 'HEAD' ? 200 : 204, headers: { ...headers, 'upload-offset': String(upload.have) } });
        }
        if (url.pathname.startsWith('/storage/v1/object/kyc/')) {
          state.uploaded = { path: url.pathname };
          return reply({ Key: url.pathname, Id: 'o1' });
        }
        if (state.approved) return reply([]); // The order board asks for much that this journey is not about.
        state.unknown.push(url.pathname); return reply({ message: 'not stubbed' }, 404);
    }
  });
  if (!process.env.REAL_TILES) {
    await context.route(url => url.hostname === 'tile.openstreetmap.org', route =>
      state.tiles ? route.fulfill({ contentType: 'image/png', body: tile }) : route.abort('failed'));
  }
}

/** Noise does not compress, so this PNG is a real picture well past 5 MB. */
async function largePhoto(page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1600;
    const pen = canvas.getContext('2d');
    const pixels = pen.createImageData(1600, 1600);
    for (let i = 0; i < pixels.data.length; i += 65536) crypto.getRandomValues(pixels.data.subarray(i, i + 65536));
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
    pen.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const photo = Buffer.from(encoded, 'base64');
  assert.ok(photo.length > 5 * 1024 * 1024, 'the test photo is not over the limit');
  return photo;
}

/** A picture under the limit goes up as it is. */
async function smallPhoto(page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#c96';
    pen.fillRect(0, 0, 320, 240);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(encoded, 'base64');
}

async function checkLayout(page, where) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 1, `${where} scrolls sideways by ${wide}px`);
}

async function journey(engine, device, name, locale, pinLater) {
  const t = copy[locale];
  const browser = await engine.launch();
  const state = { applied: null, saved: null, pinned: !pinLater, asked: [], unknown: [], documents: [], uploaded: null, signedUp: null, tiles: !pinLater, papersNeeded: pinLater, approved: false, menuFiles: [], menuUploads: [], menuDrops: 1 };
  const problems = [];
  try {
    // The open dashboard starts a service worker; in WebKit, requests of a page it controls slip past the stub.
    const context = await browser.newContext({ ...devices[device], serviceWorkers: 'block', locale: locale === 'ar' ? 'ar-EG' : 'en-GB' });
    await stubApi(context, state);
    // WebKit leaves file contents out of what a test can read from a request,
    // so note the photo as the page hands it over, and check that it opens.
    await context.addInitScript(() => {
      const send = window.fetch;
      window.fetch = async (url, options) => {
        if (options?.body instanceof FormData) {
          for (const part of options.body.values()) {
            if (!(part instanceof Blob)) continue;
            // A picture that does not open is a finding to report, not a reason to stop the upload.
            const picture = await createImageBitmap(part).catch(error => ({ width: 0, height: 0, why: String(error) }));
            window.sentPhoto = { bytes: part.size, type: part.type, width: picture.width, height: picture.height, why: picture.why };
          }
        }
        return send(url, options);
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => problems.push(error.message));
    const shot = async label => { if (screens) await page.screenshot({ path: join(screens, `${name}-${locale}-${label}.png`), fullPage: true }); };
    const press = label => page.getByRole('button', { name: label, exact: typeof label === 'string' }).click();
    const mapDrawn = () => page.waitForFunction(() => [...document.querySelectorAll('[data-testid=pin-map] img')].every(tile => tile.complete && tile.naturalWidth));
    const find = async value => { await page.getByLabel(t.box).fill(value); await press(t.find); };

    await page.goto(`${origin}/signup/`);
    await page.getByRole('button', { name: t.create, exact: true }).waitFor();
    // The form comes before the terms, so nobody has to scroll to start.
    const start = await page.getByRole('button', { name: t.create, exact: true }).boundingBox();
    assert.ok(start.y + start.height < 900, `the sign-up button sits ${Math.round(start.y)}px down`);
    await checkLayout(page, 'sign-up page');
    // Before signing up: both documents are linked, and Arabic readers are told they are in English.
    const legal = async (label, count) => {
      for (const page_ of ['partner-terms', 'privacy-restaurant']) assert.ok(await page.locator(`a[href="https://sharmeats.online/${page_}"]`).first().isVisible(), `${label}: ${page_}`);
      assert.equal(await page.getByText('(بالإنجليزية)').count(), count, label);
    };
    await legal('sign-up page', locale === 'ar' ? 1 : 0);
    await shot('0-signup');
    await page.locator('#email').fill('owner@example.invalid');
    await page.locator('#password').fill('fixture-password');
    await press(t.create);
    await page.getByText(t.confirm).waitFor();
    assert.equal(state.signedUp.email, 'owner@example.invalid');
    await page.getByRole('link', { name: t.goSignIn, exact: true }).click();
    await page.waitForURL('**/login/');
    // An Arabic phone gets Arabic without touching the language button.
    await page.getByRole('button', { name: t.signIn, exact: true }).waitFor();
    await page.locator('#email').fill('owner@example.invalid');
    await page.locator('#password').fill('fixture-password');
    await press(t.signIn);
    await press(t.notListed);
    await page.getByLabel(t.name, { exact: true }).fill('Fixture Grill');
    await page.getByLabel(t.phone, { exact: true }).fill('01000000000');
    await press(t.next);

    // The location step.
    await page.getByLabel(t.area, { exact: true }).selectOption('hadaba');
    await page.getByTestId('pin-map').locator('img').first().waitFor();
    await checkLayout(page, 'location step');
    await shot('1-location');
    await press(t.next);
    await page.getByText(t.needed).first().waitFor();

    // No location permission was granted, as on a phone where it is switched off.
    await press(t.here);
    await page.getByText(t.blocked).waitFor();
    await shot('2-blocked');
    await find('30.0444, 31.2357');
    await page.getByText(t.outside).waitFor();
    assert.equal(await page.getByText(t.pinSet).count(), 0, 'a faraway point was accepted');

    if (pinLater) {
      if (!process.env.REAL_TILES) {
        await page.getByText(t.noTiles).waitFor();
        await press(t.pinHere);
        await page.getByText(t.blind).waitFor();
        assert.equal(await page.getByText(t.pinSet).count(), 0, 'a pin went on a map that never loaded');
        await shot('3-no-map');
      }
      await page.getByLabel(t.address, { exact: true }).fill('12 King Street');
    } else {
      await mapDrawn();
      await press(t.pinHere);
      await page.getByText(t.dragFirst).waitFor();
      await find('Fixture Grill https://maps.app.goo.gl/Fixture1');
      await page.getByText(t.pinSet).waitFor();
      await shot('3-pin-set');
      await find('King Street');
      await page.getByText(t.notLink).waitFor();
      // A link that only shows a view is a hint: the owner still has to confirm it.
      await find('https://www.google.com/maps/@27.859,34.303,17z');
      await page.getByText(t.close).waitFor();
      await mapDrawn();
      await press(t.pinHere);
      await page.getByText(t.pinSet).waitFor();
      await find(`${door.lat}, ${door.lng}`);
      await page.getByText(t.pinSet).waitFor();

      // A thumb drag moves the map under the pin: right and down means west and north.
      const map = page.getByTestId('pin-map');
      await map.scrollIntoViewIfNeeded();
      await mapDrawn();
      const box = await map.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y + 30, { steps: 5 });
      await page.mouse.up();
      for (const control of await map.locator('xpath=..').getByRole('button').all()) {
        const size = await control.boundingBox();
        assert.ok(size.width >= 44 && size.height >= 44, 'map buttons are too small for a thumb');
      }
    }
    assert.equal(await page.getByText(t.needed).count(), 0, 'the warning stayed after the owner fixed it');
    await press(t.next);

    if (pinLater) await press(t.payLater);
    else {
      await press(t.wallet);
      await page.getByLabel(t.walletNo, { exact: true }).fill('01000000000');
      await page.getByLabel(t.holder, { exact: true }).fill('Fixture Owner');
    }
    await press(t.next);

    // The menu step: skipped, or two big photos and a PDF in one go over a line that drops.
    await page.getByRole('button', { name: t.skip, exact: true }).waitFor();
    await checkLayout(page, 'menu step');
    if (pinLater) await press(t.skip);
    else {
      const page1 = await largePhoto(page), page2 = await largePhoto(page);
      await page.getByLabel(t.choose, { exact: true }).setInputFiles([
        { name: 'IMG_1.png', mimeType: 'image/png', buffer: page1 }, { name: 'IMG_2.png', mimeType: 'image/png', buffer: page2 },
        { name: 'menu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') },
      ]);
      await page.getByText(t.dropped).waitFor();
      await shot('3b-menu-dropped');
      await page.getByText(t.got(3), { exact: true }).waitFor();
      await checkLayout(page, 'menu step with files');
      await shot('3c-menu');
      // The same photo once more is still one file.
      await page.getByLabel(t.choose, { exact: true }).setInputFiles([{ name: 'again.png', mimeType: 'image/png', buffer: page1 }]);
      await page.getByText('again.png').waitFor({ state: 'detached' });
      assert.equal(state.menuUploads.length, 3);
      assert.deepEqual(state.menuUploads.map(upload => [upload.bucketName, upload.contentType, upload.objectName.split('.').pop()]),
        [['menu-files', 'image/jpeg', 'jpg'], ['menu-files', 'image/jpeg', 'jpg'], ['menu-files', 'application/pdf', 'pdf']]);
      assert.ok(state.menuUploads.slice(0, 2).every(upload => upload.size > 100_000 && upload.size < 3 * 1024 * 1024 && /\/new\//.test(upload.objectName)));
      await press(t.next);
      await page.getByText(t.summary(3)).waitFor();
    }
    await page.getByText(pinLater ? t.later : t.set, { exact: true }).waitFor();
    await checkLayout(page, 'review step');
    await shot('4-review');
    // At acceptance, beside the box itself.
    assert.ok(await page.locator('label a[href="https://sharmeats.online/partner-terms"]').isVisible(), 'the terms are linked at the box');
    assert.equal(await page.getByText('الشروط مكتوبة بالإنجليزية.').count(), locale === 'ar' ? 1 : 0);
    await page.getByRole('checkbox').check();
    await press(t.submit);

    if (pinLater) {
      await page.getByText(t.addPin, { exact: true }).waitFor();
      await shot('5-pin-later');
      await find(`${door.lat}, ${door.lng}`);
      await press(t.save);
    }
    await page.getByText(t.saved, { exact: true }).waitFor();
    await checkLayout(page, 'status page');

    // Papers are asked for only while the setting is on, and can be added either way.
    await page.getByText(state.papersNeeded ? t.papersNow : t.papersLater).first().waitFor();
    assert.equal(await page.getByText(t.askPapers).count(), state.papersNeeded ? 1 : 0, 'papers in the next steps');

    // A PDF is explained; a phone photo over the 5 MB limit simply goes through.
    const taxCard = page.locator('li', { hasText: t.taxCard }).last();
    await taxCard.locator('input[type=file]').setInputFiles({ name: 'card.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
    await page.getByText(t.badFile).waitFor();
    await taxCard.locator('input[type=file]').setInputFiles({ name: 'IMG_1.png', mimeType: 'image/png', buffer: await largePhoto(page) });
    await taxCard.getByText(t.reviewing).waitFor();
    assert.match(state.uploaded.path, /restaurant-tax_card-[0-9]+\.jpg$/);
    const sent = await page.evaluate(() => window.sentPhoto);
    assert.ok(sent.bytes > 100_000 && sent.bytes < 5 * 1024 * 1024, `uploaded ${sent.bytes} bytes`);
    assert.deepEqual([sent.type, sent.width, sent.height], ['image/jpeg', 1600, 1600]);
    await shot('6-status');

    if (!pinLater) await page.getByText(t.haveMenu, { exact: true }).waitFor();
    // The menu is needed for approval, so the owner can write it before approval.
    const panel = pinLater ? t.steps : t.allIn; // The menu is here and papers can wait: nothing is left for the owner.
    await page.getByText(panel, { exact: true }).waitFor();
    await page.getByRole('link', { name: t.dishes, exact: true }).click();
    await page.getByRole('button', { name: t.section }).waitFor();
    await checkLayout(page, 'menu before approval');
    await shot('7-menu');
    await page.getByRole('link', { name: t.back, exact: true }).click();
    await page.getByText(panel, { exact: true }).waitFor();

    const { p_lat: lat, p_lng: lng, p_address: address, p_zone: zone } = state.applied;
    assert.equal(zone, 'hadaba');
    if (pinLater) {
      assert.deepEqual([lat, lng, address], [null, null, '12 King Street']);
      assert.equal(state.applied.p_payout_method, '');
      assert.deepEqual([state.saved.p_lat, state.saved.p_lng], [door.lat, door.lng]);
    } else {
      assert.ok(lat > door.lat && lat < door.lat + 0.001, `drag moved the pin to ${lat}`);
      assert.ok(lng < door.lng && lng > door.lng - 0.001, `drag moved the pin to ${lng}`);
      assert.deepEqual(state.asked, [{ link: 'https://maps.app.goo.gl/Fixture1' }]);
    }
    if (!state.papersNeeded) {
      // Approved without papers: the owner adds the licence later, from the dashboard.
      state.approved = true;
      await page.goto(`${origin}/`);
      const papers = page.getByRole('group', { name: t.papersCard, exact: true });
      await papers.scrollIntoViewIfNeeded();
      const licence = papers.locator('li', { hasText: t.licence });
      await licence.locator('input[type=file]').setInputFiles({ name: 'licence.png', mimeType: 'image/png', buffer: await smallPhoto(page) });
      await licence.getByText(t.reviewing).waitFor();
      assert.match(state.uploaded.path, /restaurant-food_license-[0-9]+\.png$/);
      const small = await page.evaluate(() => window.sentPhoto);
      assert.deepEqual([small.type, small.width, small.height], ['image/png', 320, 240], small.why);
      await checkLayout(page, 'open dashboard');
      await shot('8-papers-later');
    }
    assert.deepEqual(problems, []);
    assert.equal(state.applied.p_terms_version, '2026-12-31-merchant-v3');
    assert.deepEqual(state.unknown, []);
    console.log(`PASS ${name} ${locale} ${pinLater ? 'address now, pin later, papers needed' : 'pin now, papers later'}`);
  } catch (error) {
    const alerts = await browser.contexts()[0]?.pages()[0]?.getByRole('alert').allInnerTexts().catch(() => []);
    console.error(`FAILED ${name} ${locale}`, { alerts, problems, unknown: state.unknown, uploaded: state.uploaded });
    if (screens) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(screens, `${name}-${locale}-FAILED.png`), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}

const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', root], { stdio: 'ignore' });
try {
  for (let i = 0; i < 50 && !(await fetch(`${origin}/login/`).then(r => r.ok, () => false)); i++) await delay(200);
  for (const locale of ['ar', 'en']) {
    for (const pinLater of [false, true]) {
      await Promise.all([
        journey(chromium, 'Pixel 7', 'android', locale, pinLater),
        journey(webkit, 'iPhone 13', 'iphone', locale, pinLater),
      ]);
    }
  }
} finally {
  server.kill();
}
