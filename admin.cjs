const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE);
(async () => {
  for (const [engine, device, name] of [[chromium, 'Pixel 7', 'android'], [webkit, 'iPhone 13', 'iphone']]) {
    const browser = await engine.launch();
    const context = await browser.newContext({ ...devices[device] });
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'admin@example.invalid', app_metadata: {}, user_metadata: {}, factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }] };
    const part = v => Buffer.from(JSON.stringify(v)).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const session = { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: user.id, exp, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp', timestamp: exp }] })}.x`, refresh_token: 'f', token_type: 'bearer', expires_in: 3600, expires_at: exp, user };
    let papers = false; const unknown = new Set(), calls = [];
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    await context.route(u => u.hostname === 'placeholder.supabase.co', async route => {
      const q = route.request(), path = new URL(q.url()).pathname;
      const reply = (b, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(b) });
      if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const id = '00000000-0000-4000-8000-0000000000aa';
      const table = {
        '/auth/v1/token': session, '/auth/v1/user': user,
        '/rest/v1/users': { role: 'admin', display_name: 'Fixture admin' },
        '/rest/v1/platform_settings': [{ value: papers }],
        '/rest/v1/kyc_documents': [], '/rest/v1/menu_items': Array(6).fill({ restaurant_id: id }),
        '/rest/v1/rpc/admin_onboarding_queue': [{ id, name: 'Fixture Grill', zone: 'naama', phone: '01000000000', created_at: '2026-12-30T10:00:00Z', onboarding_status: 'submitted', onboarding_rejection_reason: null, commission_pct: 15 }],
        '/rest/v1/rpc/partner_onboarding_checklist': { terms_accepted: true, payout_ready: true, login_ready: true, location_set: true, visible: false, priced_items: 6, docs_approved: 0, docs_required: papers },
        '/rest/v1/rpc/admin_partner_applicant': { name: 'Mona Owner', role: 'owner', email: 'mona@example.invalid', mobile: null, phone: '01000000000', payout_holder: 'Mona Owner', checked_in_person: false, same_name: [{ name: 'Fixture Grill', phone: '069 3600000' }] },
        '/rest/v1/rpc/admin_restaurants_missing_papers': [{ restaurant_id: 'x', name: 'Fixture Cafe', zone: 'naama', phone: '069 3600001', approved: 1, waiting: 1 }],
      };
      if (path === '/rest/v1/rpc/admin_set_restaurant_papers_required') { papers = JSON.parse(q.postData()).p_required; calls.push(papers); return reply(null); }
      if (!(path in table)) { unknown.add(path); return reply([]); }
      const v = table[path];
      return reply(q.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(v) ? v[0] : v);
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => { console.log(name, 'asks:', d.message()); d.accept(); });
    await page.goto('http://127.0.0.1:48932/login/');
    await page.evaluate(s => { const v = JSON.stringify(s); localStorage.setItem('sb-placeholder-auth-token', v); const b = 'base64-' + btoa(unescape(encodeURIComponent(v))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); for (let i = 0; i * 3000 < b.length; i++) document.cookie = `sb-placeholder-auth-token.${i}=${b.slice(i * 3000, (i + 1) * 3000)}; path=/`; }, session);
    await page.goto('http://127.0.0.1:48932/onboarding/');
    try {
      await page.getByText('Restaurants join without business papers.').waitFor({ timeout: 15000 });
      await page.getByText(/Asking:/).waitFor();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `/tmp/o/admin-${name}-off.png`, fullPage: true });
      await page.getByRole('button', { name: 'Ask for papers again' }).click();
      await page.getByText('Restaurants need three approved papers.').waitFor();
      await page.getByText(/Still missing: approved documents/).waitFor();
      await page.screenshot({ path: `/tmp/o/admin-${name}-on.png`, fullPage: true });
      console.log(wide <= 1 ? 'PASS' : 'WIDE ' + wide, name, 'admin', JSON.stringify({ calls, errors, unknown: [...unknown] }));
    } catch (e) { await page.screenshot({ path: `/tmp/o/admin-${name}-FAILED.png` }); console.log('FAILED', name, page.url(), e.message.slice(0, 300), errors, [...unknown]); }
    await browser.close();
  }
})();
