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
  let sends = 0, codes = 0, mode = 'ok', papersFirst = true;
  const joins = [], answers = [];
  const phone = async (options = {}) => {
    const context = await browser.newContext({ ...devices['iPhone 13'], ...options });
    await context.route('**/*', async route => {
      const request = route.request(), url = request.url();
      if (url.startsWith(host + '/')) return route.continue();
      if (!url.startsWith(API)) { outbound.push(url); return route.abort(); }
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const body = request.postDataJSON();
      const say = (status, answer) => route.fulfill({ status, headers: CORS, body: JSON.stringify(answer) });
      if (url.includes('/auth/v1/otp')) { codes++; assert.equal(body.phone, '+201000000000'); return say(200, {}); }
      if (url.includes('/auth/v1/verify')) return body.token === '123456' ? say(200, { access_token: 'made.up.session', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'made-up', user: { id: '1', phone: '201000000000' } })
        : say(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
      if (url.includes('/auth/v1/logout')) return route.fulfill({ status: 204, headers: CORS });
      if (url.endsWith('/functions/v1/partner-join') || url.endsWith('/kitchen_apply')) {
        assert.equal(request.headers().authorization, 'Bearer made.up.session');
        joins.push(body); const answer = answers.shift() ?? [200, url.endsWith('/kitchen_apply') ? '1' : { kind: body.kind === 'driver' ? 'driver' : 'restaurant', token: 'a1b2'.repeat(10), waits: false }];
        return answer === 'lost' ? route.abort('connectionreset') : say(...answer);
      }
      if (url.endsWith('/functions/v1/partner-start')) {
        assert.deepEqual(body, { token: 'a1b2'.repeat(10) });
        return mode === 'expired' ? say(410, { error: 'link_ended' }) : say(200, { name: 'Test', login: 'test@fixture.invalid', password: 'fixture' });
      }
      if (url.endsWith('/partner_rules')) return say(200, { driver_papers_first: papersFirst });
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
  const open = async (page, path) => { await page.goto(host + path, { waitUntil: 'networkidle' }); await page.waitForSelector('[data-join=shop]:not([disabled]), [data-join=all]'); };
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
      assert.equal(await page.locator('a[href*="admin."]').count(), 0);
      for (const id of ['restaurant', 'driver', 'home-cook', 'chef', 'grocery', 'pharmacy', 'hotel-group']) assert.ok(await page.locator(`button[data-join=${id}]`).isVisible(), id);
      for (const box of await page.locator('.join-list > li > *').evaluateAll(all => all.map(el => el.getBoundingClientRect().height))) assert.ok(box >= 44);
      assert.ok(await fits(page), `${lang} ${width}px overflow`);
      await shot(page, `${lang}-${width}`);
      await page.context().close();
    }

    // The sign-up itself: details, a WhatsApp code, and on to the login. One sitting, on a phone.
    const token = 'a1b2'.repeat(10);
    const details = async (page, kind) => {
      if (['restaurant', 'grocery', 'pharmacy'].includes(kind)) { await page.locator('#join-shop').fill('مطعم تجريبي'); await page.locator('#join-address').fill('جنب السوق'); }
      await page.locator('#join-name').fill('اسم تجريبي'); await page.locator('#join-phone').fill('٠١٠٠٠٠٠٠٠٠٠');
      if (kind === 'driver') { await page.locator('#join-vehicle').selectOption('scooter'); await page.locator('#join-plate').fill('أ ب ج 123'); await page.locator('#join-licensed').check(); }
      else await page.locator('#join-area').selectOption('naama');
      await page.locator('#join-consent').check();
    };
    for (const [lang, kind] of [['ar', 'restaurant'], ['en', 'driver'], ['ar', 'driver'], ['en', 'grocery'], ['ar', 'pharmacy']]) {
      const page = await phone({ viewport: { width: 360, height: 780 } }); joins.length = 0; codes = 0;
      await open(page, `/join/?lang=${lang}&for=${kind}`);
      // Their form is what they see first, with no list to scroll past.
      assert.equal(await page.locator('[data-join=shop]').count(), 0);
      assert.ok(await page.locator('#join-name').evaluate(el => el.getBoundingClientRect().top < innerHeight));
      // The privacy page opens, and an Arabic reader is told when it is only in English.
      const privacy = kind === 'driver' ? '/privacy-driver/' : '/privacy-restaurant/';
      assert.ok(await page.locator(`.drive-consent a[href="${privacy}"]`).isVisible());
      const answer = await page.request.get(host + privacy); assert.equal(answer.status(), 200);
      const inEnglish = !/[\u0621-\u064a]{3}/.test((await answer.text()).replace(/<script[\s\S]*?<\/script>/g, ''));
      assert.equal(await page.getByText('الصفحة مكتوبة بالإنجليزي.').count(), lang === 'ar' && inEnglish ? 1 : 0, `${lang} ${kind}`);
      await page.locator('button[type=submit]').click(); await page.locator('.drive-error').waitFor(); assert.equal(codes, 0, 'nothing is sent for an empty form');
      await details(page, kind); assert.ok(await fits(page)); await shot(page, `${lang}-${kind}-1-details`);
      await page.locator('button[type=submit]').click(); await page.locator('#join-code').waitFor(); assert.equal(codes, 1);
      assert.ok(await page.locator('.drive-link').first().isDisabled(), 'one code a minute');
      assert.ok(await fits(page)); await shot(page, `${lang}-${kind}-2-code`);
      await page.locator('#join-code').fill('111111'); await page.locator('.drive-error').waitFor(); assert.equal(joins.length, 0);
      await page.locator('#join-code').fill('123456');
      await page.waitForURL(url => url.pathname === '/start/');
      assert.equal(new URL(page.url()).searchParams.get('lang'), lang);
      const [sent] = joins; assert.equal(joins.length, 1); assert.equal(sent.kind, kind); assert.equal(sent.details.consent, true);
      assert.equal('phone' in sent.details, false, 'the number comes from the confirmed session');
      await page.locator('.start-steps').waitFor(); assert.equal(new URL(page.url()).hash, '');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('sharmeats.start-link.v1')), `#${kind === 'driver' ? 'driver' : 'restaurant'}=${token}&join=${kind}${kind === 'driver' ? '&waits=0' : ''}`);
      await page.getByRole('button', { name: lang === 'ar' ? 'اعرض بيانات الدخول' : 'Show my login' }).click();
      await page.locator('#start-password').waitFor();
      assert.doesNotMatch(await page.locator('main').innerText(), /our message|رسالتنا/);
      assert.equal(await page.locator('a.start-again').getAttribute('href'), `/join/?lang=${lang}&for=${kind}`);
      if (kind !== 'driver') assert.equal(await page.locator('a[href*="merchant.sharmeats.online"]').getAttribute('href'), `https://merchant.sharmeats.online/login/?lang=${lang}#start=${token}`);
      await page.context().close();
    }

    // A place that is already ours leads to managing it. The confirmed number needs no second code.
    const listed = await phone(); joins.length = 0; codes = 0; answers.push([409, { error: 'already_listed' }], 'lost');
    await open(listed, '/join/?lang=en&for=restaurant'); await details(listed, 'restaurant');
    await listed.locator('button[type=submit]').click(); await listed.locator('#join-code').fill('123456');
    await listed.getByText('This place is already on our list.').waitFor(); await shot(listed, 'en-already-listed');
    assert.equal(await listed.locator('.drive-error a').getAttribute('href'), 'https://merchant.sharmeats.online/signup/?lang=en');
    await listed.locator('#join-shop').fill('Another Place'); await listed.locator('button[type=submit]').click();
    // The answer is lost: the same press again finishes it.
    await listed.getByText('nothing is made twice').waitFor(); assert.equal(await listed.locator('#join-shop').inputValue(), 'Another Place');
    await listed.locator('button[type=submit]').click(); await listed.waitForURL(url => url.pathname === '/start/');
    assert.equal(codes, 1); assert.equal(joins.length, 3); await listed.context().close();

    // A shorter name than the listing we prepared: the page asks, and the person decides.
    for (const lang of ['en', 'ar']) {
      const near = await phone(); joins.length = 0; codes = 0;
      answers.push([409, { error: 'maybe_listed', places: [{ name: 'Fixture Grill House', area: 'naama' }] }]);
      await open(near, `/join/?lang=${lang}&for=restaurant`); await details(near, 'restaurant');
      await near.locator('button[type=submit]').click(); await near.locator('#join-code').fill('123456');
      await near.locator('.join-listed').waitFor(); assert.match(await near.locator('.join-listed li').innerText(), /^Fixture Grill House · /);
      assert.ok(await fits(near)); await shot(near, `${lang}-maybe-listed`);
      assert.equal(await near.locator('.join-listed a').getAttribute('href'), `https://merchant.sharmeats.online/signup/?lang=${lang}`);
      await near.locator('.join-listed button').click(); await near.waitForURL(url => url.pathname === '/start/');
      assert.equal(codes, 1); assert.deepEqual(joins.map(j => j.details.different), [undefined, true]); await near.context().close();
    }

    // Personal review wins over the global rule, including a lost answer, a reload
    // during app installation and a fresh link after the original has expired.
    papersFirst = false;
    for (const lang of ['en', 'ar']) {
      const pending = await phone({ viewport: { width: 320, height: 700 } });
      const wait = pending.getByRole('heading', { name: lang === 'ar' ? 'استنى الموافقة' : 'Wait for approval' });
      const show = pending.getByRole('button', { name: lang === 'ar' ? 'اعرض بيانات الدخول' : 'Show my login' });
      answers.push('lost', [200, { kind: 'driver', token, waits: true }]);
      await open(pending, `/join/?lang=${lang}&for=driver`); await details(pending, 'driver');
      await pending.locator('button[type=submit]').click(); await pending.locator('#join-code').fill('123456');
      await pending.locator('.drive-error').waitFor(); await pending.locator('button[type=submit]').click();
      await wait.waitFor(); assert.equal(new URL(pending.url()).search, `?lang=${lang}`);
      await pending.reload({ waitUntil: 'networkidle' }); await wait.waitFor();
      assert.doesNotMatch(await pending.locator('main').innerText(), /You can start without|تقدر تبدأ من غيرها|Add your papers when you can|ضيف أوراقك لما تقدر/);
      assert.ok(await fits(pending));
      mode = 'expired'; await show.click(); await pending.locator('section.drive-card h1').waitFor(); mode = 'ok';
      await pending.locator('a.start-again').click(); await pending.locator('#join-vehicle').waitFor();
      const before = codes;
      const renewed = 'aabb'.repeat(10);
      answers.push([200, { kind: 'driver', token: renewed, waits: true }]);
      await details(pending, 'driver'); await pending.locator('button[type=submit]').click();
      await pending.locator('#join-code').fill('123456'); await pending.locator('.start-steps').waitFor();
      assert.equal(codes, before + 1); await wait.waitFor();
      assert.equal(await pending.evaluate(() => sessionStorage.getItem('sharmeats.start-link.v1')), `#driver=${renewed}&join=driver&waits=1`);
      // A different link in this tab must not inherit the old driver's status.
      await pending.evaluate(value => { window.location.hash = value; }, `#driver=${token}`);
      await pending.getByRole('heading', { name: lang === 'ar' ? 'ضيف أوراقك لما تقدر' : 'Add your papers when you can' }).waitFor();
      assert.equal(await wait.count(), 0);
      assert.equal(await pending.locator('a.start-again').count(), 0);
      await pending.context().close();
    }
    const missing = await phone();
    await missing.goto(`${host}/start/?lang=en`, { waitUntil: 'networkidle' });
    assert.equal(await missing.locator('a.start-again').getAttribute('href'), '/join/?lang=en');
    await missing.context().close();

    // An admin-sent login still opens from its original WhatsApp message.
    for (const [first, words] of [[true, 'Add your papers before your first delivery'], [false, 'Add your papers when you can']]) {
      papersFirst = first; const start = await phone(); await start.goto(`${host}/start/?lang=en#driver=${token}`, { waitUntil: 'networkidle' });
      await start.getByRole('heading', { name: words }).waitFor(); await shot(start, `en-start-papers-${first ? 'first' : 'later'}`);
      await start.getByRole('button', { name: 'Show my login' }).click();
      await start.getByText('open the link in our message again').waitFor();
      assert.equal(await start.locator('a.start-again').count(), 0); await start.context().close();
    }
    papersFirst = true;

    // A home cook applies with the same code, then carries on in the app.
    const cook = await phone({ locale: 'ar-EG' }); joins.length = 0; records.clear();
    await open(cook, '/join/?lang=ar&for=home-cook'); await cook.getByRole('heading', { name: 'طباخ أكل بيتي' }).waitFor();
    await cook.getByText('مش محتاج أوراق دلوقتي').waitFor();
    await details(cook, 'home_cook'); await shot(cook, 'ar-home-cook');
    await cook.locator('button[type=submit]').click(); await cook.locator('#join-code').fill('123456'); await cook.getByText('طلبك وصلنا').waitFor();
    assert.deepEqual(joins, [{ p_data: { name: 'اسم تجريبي', area: 'Naama Bay', bio: '', offers_meals: true, offers_chef: false } }]);
    assert.equal(await cook.locator('.join-button').getAttribute('href'), '/ar/cook/'); assert.equal((await cook.request.get(host + '/ar/cook/')).status(), 200);
    await shot(cook, 'ar-cook-applied'); await cook.context().close();

    // No code arrives: a cook leaves a number, a driver and a restaurant get their older way in.
    const quiet = await phone(); await open(quiet, '/join/?lang=en&for=home-cook'); await details(quiet, 'home_cook');
    await quiet.locator('button[type=submit]').click(); await quiet.locator('[data-join=no-code]').click();
    await fill(quiet); await quiet.locator('button[type=submit]').click(); await quiet.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.deepEqual([...records.values()].map(record => record.kind), ['home_cook']);
    await open(quiet, '/join/?lang=en&for=driver'); await details(quiet, 'driver'); await quiet.locator('button[type=submit]').click();
    await quiet.locator('[data-join=no-code]').click(); await quiet.waitForURL(url => url.pathname === '/drive/' && url.searchParams.get('form') === '1'); await quiet.locator('#rider-name').waitFor();
    await quiet.context().close(); records.clear(); sends = 0;

    // A link to a service that isn't open says so on the form itself.
    for (const [path, words] of [['grocery', 'We don’t deliver groceries yet.'], ['pharmacy', 'We don’t deliver from pharmacies yet.'], ['shop', 'We don’t deliver from shops yet.'], ['meal-plan', 'We don’t offer meal plans yet.']]) {
      const closed = await phone(); await open(closed, `/join/?lang=en&for=${path}`);
      await closed.locator('.drive-card-lead', { hasText: words }).waitFor();
      if (path === 'pharmacy') await shot(closed, 'en-pharmacy');
      await closed.context().close();
    }

    // A shared category link opens that form. Missing details are explained and nothing is sent.
    const page = await phone({ locale: 'ar-EG' });
    await open(page, '/join/?lang=ar&for=shop');
    await page.getByRole('heading', { name: 'محل', exact: true }).waitFor();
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

    // A shop is saved but its answer is lost, and they choose meals for staff instead.
    // They must see the shop request, and the second one is sent only when they send it.
    const kinds = () => [...records.values()].map(record => record.kind);
    const ar = await phone({ locale: 'ar-EG', viewport: { width: 390, height: 844 } });
    ar.on('dialog', dialog => dialog.accept());
    records.clear(); await open(ar, '/join/?lang=ar&for=shop'); await fill(ar);
    mode = 'lost'; await ar.locator('button[type=submit]').click(); await ar.locator('.drive-error').waitFor();
    // While nobody can say what happened to it, nothing new starts.
    await list(ar);
    mode = 'down'; await ar.locator('[data-join=meal-plan]').click(); await ar.getByText('فما بدأناش طلب جديد').waitFor();
    assert.equal(await ar.locator('#join-card').innerText(), 'محل');
    mode = 'ok'; await ar.locator('[data-join=meal-plan]').click(); await ar.getByText('بياناتك وصلتنا').waitFor();
    assert.equal(await ar.locator('.join-kind').innerText(), 'محل');
    await ar.locator('.join-left-out').waitFor(); assert.deepEqual(kinds(), ['shop']);
    assert.ok(await fits(ar)); await shot(ar, 'ar-first-request');
    await ar.getByRole('button', { name: 'سيب بيانات لحاجة تانية' }).click();
    await ar.getByRole('heading', { name: 'وجبات لفريق شغلك' }).waitFor();
    // Agreeing to the first request is not agreeing to the second.
    assert.equal(await ar.locator('.drive-consent input').isChecked(), false);
    await fill(ar); await ar.locator('button[type=submit]').click(); await ar.getByText('بياناتك وصلتنا').waitFor();
    assert.equal(await ar.locator('.join-kind').innerText(), 'وجبات لفريق شغلك');
    assert.equal(await ar.locator('.join-left-out').count(), 0);
    assert.deepEqual(kinds(), ['shop', 'meal_plan']); assert.equal(records.size, 2);
    await ar.context().close();

    // The first try never arrived: choosing again starts clean, with one request of the new kind.
    const lost = await phone(); records.clear(); await open(lost, '/join/?lang=en&for=shop'); await fill(lost);
    mode = 'gone'; await lost.locator('button[type=submit]').click(); await lost.locator('.drive-error').waitFor();
    await list(lost); await lost.locator('[data-join=hotel-group]').click(); await lost.getByRole('heading', { name: 'Hotel with several outlets' }).waitFor();
    await fill(lost); await lost.locator('button[type=submit]').click(); await lost.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(await lost.locator('.join-kind').innerText(), 'Hotel with several outlets'); assert.deepEqual(kinds(), ['hotel_group']);
    await lost.context().close();

    // The same request sent again is one request. A corrected one is not passed off as sent.
    const again = await phone(); records.clear(); await open(again, '/join/?lang=en&for=shop'); await fill(again);
    mode = 'lost'; await again.locator('button[type=submit]').click(); await again.locator('.drive-error').waitFor();
    await again.locator('#join-name').fill('Somebody Else'); await again.locator('button[type=submit]').click();
    await again.locator('.join-left-out').waitFor(); assert.equal(records.size, 1);
    await again.context().close();
    const same = await phone(); records.clear(); await open(same, '/join/?lang=en&for=shop'); await fill(same);
    mode = 'lost'; await same.locator('button[type=submit]').click(); await same.locator('.drive-error').waitFor();
    await same.locator('button[type=submit]').click(); await same.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(await same.locator('.join-left-out').count(), 0); assert.equal(records.size, 1);
    await same.context().close();

    // A slow connection and an impatient thumb still send once.
    const slow = await phone(); await open(slow, '/join/?lang=en&for=meal-plan'); await fill(slow);
    const before = sends; mode = 'slow';
    await slow.locator('button[type=submit]').dblclick(); await slow.getByRole('heading', { name: 'We have your details' }).waitFor();
    assert.equal(sends, before + 1); mode = 'ok';
    // An unknown category is ignored, and the language switch keeps the choice.
    const odd = await phone(); await open(odd, '/join/?lang=en&for=admin'); assert.equal(await odd.locator('#join-name').count(), 0);
    await odd.locator('[data-join=hotel-group]').click(); await odd.locator('#join-name').waitFor();
    await odd.getByRole('button', { name: 'العربية' }).click(); await odd.getByRole('heading', { name: 'فندق فيه أكتر من مطعم' }).waitFor();
    assert.equal(new URL(odd.url()).search, '?lang=ar&for=hotel-group');

    assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
    console.log('Join page passed: Arabic and English, 320 to 820px, sign-up with a code for every kind, already listed, lost answer, change of mind, slow connection, return visit, private link, no real requests.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
