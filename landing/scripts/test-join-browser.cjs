const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
// Runs only against the local CI export. Every API call is answered here, so nothing real is sent.
const host = process.env.JOIN_FIXTURE_ORIGIN || 'http://127.0.0.1:48931';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(host)) throw Error('Use a loopback static fixture server');
const API = 'https://sharmeats-tracking-ci.invalid/';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'content-type': 'application/json' };
const STORAGE = 'sharmeats.partner-inquiry.receipt.v1';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const errors = [], outbound = [];
  const records = new Map();
  let sends = 0, mode = 'ok';
  const phone = async (options = {}) => {
    const context = await browser.newContext({ ...devices['iPhone 13'], ...options });
    await context.route('**/*', async route => {
      const request = route.request(), url = request.url();
      if (url.startsWith(host + '/')) return route.continue();
      if (!url.startsWith(API)) { outbound.push(url); return route.abort(); }
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const body = request.postDataJSON();
      if (url.endsWith('/submit_partner_inquiry')) {
        sends++;
        assert.match(body.p_receipt, /^[a-f0-9]{64}$/); assert.equal(body.p_phone, '+201000000000'); assert.equal(body.p_consent, true);
        if (mode === 'slow') await new Promise(done => setTimeout(done, 1500));
        // The request never arrived.
        if (mode === 'gone') { mode = 'ok'; return route.abort('connectionreset'); }
        const details = JSON.stringify([body.p_kind, body.p_name, body.p_phone, body.p_area]);
        // As in 326: a receipt answers only for the request it was made for.
        if (records.has(body.p_receipt) && records.get(body.p_receipt).details !== details)
          return route.fulfill({ status: 400, headers: CORS, body: '{"code":"23514","message":"INQUIRY_MISMATCH"}' });
        if (!records.has(body.p_receipt)) records.set(body.p_receipt, { status: 'new', kind: body.p_kind, details });
        // The request arrived but the answer is lost, as on a bad connection.
        if (mode === 'lost') { mode = 'ok'; return route.abort('connectionreset'); }
      } else if (mode === 'down') return route.fulfill({ status: 503, headers: CORS, body: '{"message":"down"}' });
      const known = records.get(body.p_receipt);
      return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify(known ? { kind: known.kind, status: known.status } : null) });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return page;
  };
  const open = async (page, path) => { await page.goto(host + path, { waitUntil: 'networkidle' }); await page.waitForSelector('[data-join=grocery]:not([disabled]), [data-join=all]'); };
  const list = page => page.locator('[data-join=all]').click();
  const fits = page => page.evaluate(() => innerWidth === document.documentElement.scrollWidth);
  const shot = async (page, name) => { if (process.env.JOIN_SCREENS) await page.screenshot({ path: `${process.env.JOIN_SCREENS}/${name}.png`, fullPage: true }); };
  const fill = async page => {
    await page.locator('#join-name').fill('Test Person');
    await page.locator('#join-phone').fill('٠١٠٠٠٠٠٠٠٠٠'); await page.locator('#join-area').selectOption('naama'); await page.locator('.drive-consent input').check();
  };
  try {
    for (const lang of ['ar', 'en']) for (const width of [320, 390, 820]) {
      const page = await phone({ viewport: { width, height: 844 } });
      await open(page, `/join/?lang=${lang}`);
      assert.equal(await page.locator('main').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
      const wanted = { restaurant: `https://merchant.sharmeats.online/signup/?lang=${lang}`, hotel: `https://merchant.sharmeats.online/signup/?lang=${lang}`,
        driver: `/drive/?lang=${lang}` };
      for (const [id, href] of Object.entries(wanted)) {
        assert.equal(await page.locator(`a[data-join=${id}]`).getAttribute('href'), href);
        // Every page we point to on this site has to be in the same build.
        if (href.startsWith('/')) assert.equal((await page.request.get(host + href)).status(), 200, href);
      }
      assert.equal(await page.locator('a[href*="admin."]').count(), 0);
      for (const id of ['home-cook', 'chef', 'grocery', 'pharmacy']) assert.ok(await page.locator(`button[data-join=${id}]`).isVisible(), id);
      for (const box of await page.locator('.join-list > li > *').evaluateAll(all => all.map(el => el.getBoundingClientRect().height))) assert.ok(box >= 44);
      assert.ok(await fits(page), `${lang} ${width}px overflow`);
      await shot(page, `${lang}-${width}`);
      await page.context().close();
    }

    // A home cook: three details, one tick, done. The app is only another way in.
    const cook = await phone({ locale: 'ar-EG' }); records.clear();
    await open(cook, '/join/?lang=ar&for=home-cook'); await cook.getByRole('heading', { name: 'طباخ أكل بيتي' }).waitFor();
    assert.equal(await cook.locator('.drive-card :is(input,select)').count(), 4);
    // Their form is what they see first, with no list to scroll past.
    assert.equal(await cook.locator('[data-join=grocery]').count(), 0);
    assert.ok(await cook.locator('#join-name').evaluate(el => el.getBoundingClientRect().bottom < innerHeight));
    assert.equal(await cook.locator('.drive-card a[href="/ar/cook/"]').count(), 1);
    assert.equal((await cook.request.get(host + '/ar/cook/')).status(), 200);
    await cook.getByText('مش محتاج أوراق دلوقتي').waitFor(); await shot(cook, 'ar-home-cook');
    await fill(cook); await cook.locator('button[type=submit]').click(); await cook.getByText('بياناتك وصلتنا').waitFor();
    assert.deepEqual([...records.values()].map(record => record.kind), ['home_cook']);
    await cook.getByText('مش محتاج أوراق دلوقتي').waitFor(); await shot(cook, 'ar-cook-received');
    await cook.context().close(); records.clear(); sends = 0;

    // A link to a service that isn't open says so on the form itself.
    for (const [path, words] of [['grocery', 'We don’t deliver groceries yet.'], ['pharmacy', 'We don’t deliver from pharmacies.'], ['shop', 'We don’t deliver from shops yet.'], ['meal-plan', 'We don’t offer meal plans yet.']]) {
      const closed = await phone(); await open(closed, `/join/?lang=en&for=${path}`);
      await closed.locator('.drive-card-lead', { hasText: words }).waitFor();
      if (path === 'pharmacy') await shot(closed, 'en-pharmacy');
      await closed.context().close();
    }

    // A shared category link opens that form. Missing details are explained and nothing is sent.
    const page = await phone({ locale: 'ar-EG' });
    await open(page, '/join/?lang=ar&for=grocery');
    await page.getByRole('heading', { name: 'سوبر ماركت أو بقالة' }).waitFor();
    await page.locator('button[type=submit]').click(); await page.locator('.drive-error').waitFor();
    assert.equal(sends, 0);
    await shot(page, 'ar-form');
    // The answer is lost, the page says so, and the retry makes no second copy.
    mode = 'lost'; await fill(page); await page.locator('button[type=submit]').click(); await page.locator('.drive-error').waitFor();
    assert.equal(await page.locator('#join-name').inputValue(), 'Test Person');
    // They leave before retrying. The saved key finds the request again.
    await page.reload({ waitUntil: 'networkidle' }); await page.getByText('بياناتك وصلتنا').waitFor();
    assert.equal(records.size, 1);
    const link = await page.locator('#join-link').inputValue();
    assert.equal(new URL(link).pathname, '/join/'); assert.match(new URL(link).hash, /^#receipt=[a-f0-9]{64}$/);
    await shot(page, 'ar-received');
    // The team moves it on; a check shows it. A failed check never turns into "not found".
    const key = [...records.keys()][0]; records.get(key).status = 'contacted';
    mode = 'down'; await page.getByRole('button', { name: 'شوف الحالة تاني' }).click(); await page.locator('.drive-error').waitFor();
    assert.ok(await page.getByText('بياناتك وصلتنا').isVisible()); mode = 'ok';
    await page.getByRole('button', { name: 'شوف الحالة تاني' }).click(); await page.getByText('بنتواصل معاك').waitFor();

    // The private link works on another phone, and leaves the address bar.
    const other = await phone();
    await open(other, new URL(link).pathname + '?lang=en' + new URL(link).hash); await other.getByRole('heading', { name: 'We are in touch' }).waitFor();
    assert.equal(new URL(other.url()).hash, '');
    assert.ok(!(await other.locator('main').innerText()).includes('Test Person'));
    other.once('dialog', dialog => dialog.accept());
    await other.getByRole('button', { name: 'Leave details for something else' }).click();
    assert.equal(await other.evaluate(name => localStorage.getItem(name), STORAGE), null);
    await open(other, '/join/?lang=en#receipt=' + '0'.repeat(64)); await other.getByText('No request was found with that private link.').waitFor();

    // Grocery is saved but its answer is lost, and they choose meals for staff instead.
    // They must see the grocery request, and the second one is sent only when they send it.
    const kinds = () => [...records.values()].map(record => record.kind);
    const ar = await phone({ locale: 'ar-EG', viewport: { width: 390, height: 844 } });
    ar.on('dialog', dialog => dialog.accept());
    records.clear(); await open(ar, '/join/?lang=ar&for=grocery'); await fill(ar);
    mode = 'lost'; await ar.locator('button[type=submit]').click(); await ar.locator('.drive-error').waitFor();
    // While nobody can say what happened to it, nothing new starts.
    await list(ar);
    mode = 'down'; await ar.locator('[data-join=meal-plan]').click(); await ar.getByText('فما بدأناش طلب جديد').waitFor();
    assert.equal(await ar.locator('#join-card').innerText(), 'سوبر ماركت أو بقالة');
    mode = 'ok'; await ar.locator('[data-join=meal-plan]').click(); await ar.getByText('بياناتك وصلتنا').waitFor();
    assert.equal(await ar.locator('.join-kind').innerText(), 'سوبر ماركت أو بقالة');
    await ar.locator('.join-left-out').waitFor(); assert.deepEqual(kinds(), ['grocery']);
    assert.ok(await fits(ar)); await shot(ar, 'ar-first-request');
    await ar.getByRole('button', { name: 'سيب بيانات لحاجة تانية' }).click();
    await ar.getByRole('heading', { name: 'وجبات لفريق شغلك' }).waitFor();
    // Agreeing to the first request is not agreeing to the second.
    assert.equal(await ar.locator('.drive-consent input').isChecked(), false);
    await fill(ar); await ar.locator('button[type=submit]').click(); await ar.getByText('بياناتك وصلتنا').waitFor();
    assert.equal(await ar.locator('.join-kind').innerText(), 'وجبات لفريق شغلك');
    assert.equal(await ar.locator('.join-left-out').count(), 0);
    assert.deepEqual(kinds(), ['grocery', 'meal_plan']); assert.equal(records.size, 2);
    await ar.context().close();

    // The first try never arrived: choosing again starts clean, with one request of the new kind.
    const lost = await phone(); records.clear(); await open(lost, '/join/?lang=en&for=grocery'); await fill(lost);
    mode = 'gone'; await lost.locator('button[type=submit]').click(); await lost.locator('.drive-error').waitFor();
    await list(lost); await lost.locator('[data-join=shop]').click(); await lost.getByRole('heading', { name: 'Shop', exact: true }).waitFor();
    await fill(lost); await lost.locator('button[type=submit]').click(); await lost.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(await lost.locator('.join-kind').innerText(), 'Shop'); assert.deepEqual(kinds(), ['shop']);
    await lost.context().close();

    // The same request sent again is one request. A corrected one is not passed off as sent.
    const again = await phone(); records.clear(); await open(again, '/join/?lang=en&for=grocery'); await fill(again);
    mode = 'lost'; await again.locator('button[type=submit]').click(); await again.locator('.drive-error').waitFor();
    await again.locator('#join-name').fill('Somebody Else'); await again.locator('button[type=submit]').click();
    await again.locator('.join-left-out').waitFor(); assert.equal(records.size, 1);
    await again.context().close();
    const same = await phone(); records.clear(); await open(same, '/join/?lang=en&for=grocery'); await fill(same);
    mode = 'lost'; await same.locator('button[type=submit]').click(); await same.locator('.drive-error').waitFor();
    await same.locator('button[type=submit]').click(); await same.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(await same.locator('.join-left-out').count(), 0); assert.equal(records.size, 1);
    await same.context().close();

    // A slow connection and an impatient thumb still send once.
    const slow = await phone(); await open(slow, '/join/?lang=en&for=pharmacy'); await fill(slow);
    const before = sends; mode = 'slow';
    await slow.locator('button[type=submit]').dblclick(); await slow.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(sends, before + 1); mode = 'ok';
    // An unknown category is ignored, and the language switch keeps the choice.
    const odd = await phone(); await open(odd, '/join/?lang=en&for=admin'); assert.equal(await odd.locator('#join-name').count(), 0);
    await odd.locator('[data-join=hotel-group]').click(); await odd.locator('#join-name').waitFor();
    await odd.getByRole('button', { name: 'العربية' }).click(); await odd.getByRole('heading', { name: 'فندق فيه أكتر من مطعم' }).waitFor();
    assert.equal(new URL(odd.url()).search, '?lang=ar&for=hotel-group');

    assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
    console.log('Join page passed: Arabic and English, 320 to 820px, lost answer, change of mind, slow connection, return visit, private link, no real requests.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
