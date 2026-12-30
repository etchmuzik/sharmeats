// The customer's tracking screen opened straight from a cold start, as from an
// alert, on the disposable loopback stack: a status change and the rider's position
// must arrive live, and a change made while the connection was cut must catch up.
// Runs last: it works on its own copies of an order, written without triggers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createOrderRoleBrowser } from './order-role-browser.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const proof = JSON.parse(readFileSync(process.env.E2E_EVIDENCE_PATH, 'utf8'));
const output = process.env.E2E_BROWSER_ARTIFACTS;
const { serve, signInCustomer, openContext } = createOrderRoleBrowser(fixture);
const api = new URL(fixture.url);
const sql = text => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', text], { encoding: 'utf8' }).trim();

const metro = await serve('customer', 8464);
const browser = await chromium.launch({ headless: true });
try {
  for (const { locale, orderId: source } of proof.results) {
    const id = randomUUID();
    sql(`set session_replication_role=replica; insert into public.orders
      select (jsonb_populate_record(null::public.orders, to_jsonb(o) || jsonb_build_object('id','${id}','short_code','T${id.slice(0, 6)}','status','accepted','idempotency_key',null))).* from public.orders o where o.id='${source}'`);
    const setStatus = status => sql(`set session_replication_role=replica; update public.orders set status='${status}' where id='${id}'`);
    const user = fixture.users['customer_' + locale];
    const { ctx, page } = await openContext(browser, 'customer', metro, user, locale, await signInCustomer(user));
    try {
      const answers = [];
      const sockets = new Set();
      let cut = false;
      await page.routeWebSocket(url => url.host === api.host && url.pathname.startsWith('/realtime/'), socket => {
        if (cut) return void socket.close();
        const server = socket.connectToServer();
        sockets.add(socket);
        server.onMessage(message => {
          const text = String(message);
          if (text.includes('"system"') || text.includes('driver_loc')) answers.push(text);
          socket.send(message);
        });
      });
      const answered = async test => {
        for (let i = 0; i < 100; i++) { if (answers.some(test)) return true; await delay(100); }
        return false;
      };
      const flowing = text => text.includes('status:tracking') && text.includes('"status":"ok"') && text.includes('"system"');

      // Cold start: this page is the first one the app opens.
      await page.goto(metro.url + '/order/' + id, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('order-tracking-screen').waitFor();
      assert.ok(await answered(flowing), 'The first join must carry the saved sign-in');
      const start = performance.now();
      const screen = page.getByTestId('order-tracking-screen');
      const before = await screen.innerText();
      setStatus('out_for_delivery');
      await page.waitForFunction(old => document.querySelector('[data-testid="order-tracking-screen"]')?.innerText !== old, before, { timeout: 10000 });
      const liveMs = Math.round(performance.now() - start);
      assert.ok(await answered(text => text.includes(':driver_loc') && text.includes('phx_reply') && text.includes('"status":"ok"')), 'The rider position channel must be allowed');

      // The connection drops, the order is delivered meanwhile, and it comes back.
      answers.length = 0;
      cut = true;
      for (const socket of sockets) await socket.close();
      setStatus('delivered');
      await delay(3000);
      cut = false;
      await page.getByTestId('order-terminal-heading').waitFor({ timeout: 30000 });
      assert.ok(await answered(flowing), 'Live updates must resume after a reconnect');
      await page.screenshot({ path: join(output, `tracking-live-${locale}.png`) });
      console.log('PASS cold-start tracking', locale, `change shown live in ${liveMs} ms, and live again after a cut connection`);
    } catch (error) {
      await page.screenshot({ path: join(output, `tracking-live-${locale}-failure.png`) }).catch(() => {});
      throw error;
    } finally { await ctx.close(); }
  }
} finally { await browser.close(); metro.close(); }
