import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Open the normal apps on a disposable local Supabase stack. */
export function createOrderRoleBrowser(fixture) {
  const api = new URL(fixture.url);
  assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321');

  async function serve(role, port) {
    const child = spawn(process.execPath, ['--dns-result-order=ipv4first', 'node_modules/expo/bin/cli', 'start', '--localhost', '--port', String(port), '--max-workers', '2'], {
      cwd: resolve(root, 'apps', role), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_USE_SUPABASE: 'true',
        EXPO_PUBLIC_SUPABASE_URL: api.origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey, EXPO_PUBLIC_POSTHOG_API_KEY: '',
        EXPO_PUBLIC_SENTRY_DSN: '', SENTRY_DISABLE_AUTO_UPLOAD: 'true' },
    });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-20000); });
    const close = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} };
    const url = 'http://127.0.0.1:' + port;
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline && child.exitCode === null) {
      if (await fetch(url + '/status', { signal: AbortSignal.timeout(1200) }).then(r => r.text()).catch(() => '') === 'packager-status:running') {
        return { url, close, log: () => log };
      }
      await delay(500);
    }
    close();
    throw new Error(role + ' Metro did not start: ' + log.slice(-900));
  }

  async function signInCustomer(user) {
    const response = await fetch(api.origin + '/auth/v1/token?grant_type=password', { method: 'POST', redirect: 'error',
      headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }) });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.user.id, user.id);
    return session;
  }

  async function openContext(browser, role, metro, user, locale, customerSession) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      locale: locale === 'ar' ? 'ar-EG' : 'en-US', serviceWorkers: 'block', permissions: [] });
    // Local requests run normally unless a scenario intercepts one. A context
    // handler that also continues them can race the page handler during reload.
    await ctx.route(url => ![metro.url, api.origin].includes(url.origin) &&
      !['data:', 'blob:'].includes(url.protocol), route => route.abort());
    if (role === 'customer') {
      // The customer app uses phone OTP. Open an already authenticated fixture
      // session minted by GoTrue, exactly as a returning customer would have it.
      const session = customerSession ?? await signInCustomer(user);
      assert.equal(session.user.id, user.id);
      await ctx.addInitScript(({ session, key, locale }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session));
        if (!localStorage.getItem('@sharmeats:session:v1')) localStorage.setItem('@sharmeats:session:v1', JSON.stringify({
          isSignedIn: true, phone: '+201000000000', locale, currency: 'EGP', pushPrimerAsked: true, allergyNudgeDismissed: true,
          selectedAddressId: 'e2e10000-0000-4000-8000-00000000000' + (locale === 'ar' ? '6' : '7'),
        }));
      }, { session, key: 'sb-' + api.hostname.split('.')[0] + '-auth-token', locale });
    } else {
      // A returning kitchen/driver stores its language separately from the browser and customer.
      const key = role === 'driver' ? 'sharmeats.driver.locale' : 'restaurant:locale';
      await ctx.addInitScript(({ key, locale }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, locale);
      }, { key, locale });
    }
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', error => {
      const missing = error.message.match(/(?:Unable to resolve module|Cannot find module)\s+['"]?([@\w/.-]+)/i);
      const method = error.message.match(/(?:^|\.)([A-Za-z_$][\w$]*) is not a function\b/);
      const property = error.message.match(/Cannot read properties of (?:null|undefined) \(reading '([A-Za-z_$][\w$]*)'\)/);
      if (errors.length < 12) errors.push(missing ? 'Missing module ' + missing[1]
        : method ? 'Missing JS method ' + method[1] : property ? 'Unavailable JS property ' + property[1] : 'Page exception ' + error.name);
    });
    page.on('response', async response => {
      if (response.status() < 400 || errors.length >= 12) return;
      const url = new URL(response.url());
      // Strip query strings and permit only public route identifiers. Never
      // include session headers or the fixture login in runner diagnostics.
      const route = url.origin === api.origin && url.pathname.match(/^\/(?:auth|rest)\/v1\/(?:rpc\/)?[a-z_]+/);
      if (route) {
        let detail = '';
        if (url.pathname.startsWith('/rest/v1/')) {
          const failure = await response.json().catch(() => null);
          const code = typeof failure?.code === 'string' && /^(?:[A-Z0-9]{5}|PGRST\d{3})$/.test(failure.code) ? failure.code : '';
          const column = typeof failure?.message === 'string' && failure.message.match(/^column ([a-z_][a-z_0-9]*(?:\.[a-z_][a-z_0-9]*)?) does not exist$/i);
          if (code) detail += ' ' + code;
          if (column) detail += ' missing column ' + column[1];
        }
        if (errors.length < 12) errors.push(response.status() + ' ' + route[0] + detail);
      } else if (url.origin === metro.url) errors.push(response.status() + ' Metro resource');
    });
    page.setDefaultTimeout(60000);
    page.setDefaultNavigationTimeout(150000);
    return { page, ctx, errors };
  }

  async function signInStaff(page, metro, role, user) {
    await page.goto(metro.url + '/signin', { waitUntil: 'domcontentloaded' });
    await page.getByTestId(role + '-email-input').fill(user.email);
    await page.getByTestId(role + '-password-input').fill(user.password);
    await page.getByTestId(role + '-signin-button').click();
    await page.waitForURL(url => url.pathname === '/home');
  }

  return { serve, openContext, signInStaff, signInCustomer };
}
