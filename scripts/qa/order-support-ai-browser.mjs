// Exercise the actual RN Web support composer and the real Deno worker,
// on the disposable full Supabase stack. No hosted URL or vendor credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { signedApi } from './order-decision-browser.mjs';

const db = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const workerUrl = 'http://127.0.0.1:8000/';
const localApi = 'http://127.0.0.1:54321';
const flagSql = enabled => "update public.platform_settings set value='" + (enabled ? 'true' : 'false') + "'::jsonb where key='support_ai_enabled'";
const sql = command => execFileSync('psql', [db, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', command],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

async function awaitWorker(worker) {
  const until = Date.now() + 45_000;
  while (Date.now() < until) {
    assert.equal(worker.exitCode, null, 'Disposable Deno support worker stopped');
    const response = await fetch(workerUrl, { method:'GET', signal: AbortSignal.timeout(1_000) }).catch(() => null);
    if (response?.status === 405) return;
    await delay(200);
  }
  throw new Error('Disposable support worker did not start');
}

export async function verifySupportAi({page, metro, fixture, orderId, locale}) {
  assert.equal(new URL(fixture.url).origin, localApi, 'Never exercise support on hosted Supabase');
  assert.equal(sql("select coalesce(value#>>'{}','') from public.platform_settings where key='functions_base_url'"), '',
    'Push transport must be off on the disposable database');
  assert.equal(sql("select value::text from public.platform_settings where key='support_ai_enabled'"), 'false');
  const envOutput = execFileSync('supabase', ['status', '-o', 'env'], { encoding:'utf8', stdio:['ignore','pipe','ignore'] });
  const entries = Object.fromEntries([...envOutput.matchAll(/^(\w+)="([^"]*)"$/gm)].map(([,k,v]) => [k,v]));
  assert.equal(new URL(entries.API_URL).origin, localApi);
  assert.ok(entries.SERVICE_ROLE_KEY, 'Loopback worker requires its disposable service key');
  assert.equal(await fetch(workerUrl, {signal:AbortSignal.timeout(700)}).then(() => 'in use', () => 'unused'), 'unused');
  const secret = randomBytes(32).toString('hex');
  const worker = spawn('deno', ['run', '--allow-net=0.0.0.0:8000,127.0.0.1:54321',
    '--allow-env',
    'supabase/functions/support-ai/index.ts'], {
    stdio: ['ignore','ignore','inherit'],
    env: {PATH: process.env.PATH, HOME: process.env.HOME, DENO_DIR: process.env.DENO_DIR,
      SUPABASE_URL:localApi, SUPABASE_SERVICE_ROLE_KEY:entries.SERVICE_ROLE_KEY, PUSH_INTERNAL_SECRET:secret,
      SUPPORT_AI_USE_MODEL:'false'},
  });
  const closed = once(worker, 'close');
  let enabled = false;
  const tick = () => fetch(workerUrl, {method:'POST', headers:{'x-internal-secret':secret}, signal:AbortSignal.timeout(15_000)});
  try {
    await awaitWorker(worker);
    const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
    const ar = locale === 'ar';
    await page.goto(metro.url + '/order/' + orderId, {waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:labels['order.getHelp'],exact:true}).last().click();
    await page.waitForURL(u => u.pathname === '/help');
    await page.getByRole('radio',{name:labels['orderHelp.order_late'],exact:true}).click();
    await page.getByRole('textbox',{name:labels['orderHelp.details'],exact:true})
      .fill(ar ? 'الطلب اتأخر' : 'My order was late');
    sql(flagSql(true));
    enabled = true;
    const [submission] = await Promise.all([
      page.waitForResponse(res => res.url() === localApi + '/rest/v1/rpc/post_order_support_report' && res.request().method() === 'POST'),
      page.getByRole('button',{name:labels['orderHelp.send'],exact:true}).click(),
    ]);
    assert.equal(submission.status(),200);
    const receipt = await submission.json();
    assert.match(receipt.case_id,/^[0-9a-f-]{36}$/);
    await page.waitForURL(u => u.pathname === '/support' && u.searchParams.get('caseId') === receipt.case_id);
    const reply = ar ? /مساعد شرم إيتس الآلي: آخر حالة متسجلة: الطلب متسجل إنه اتسلّم/ : /Sharm Eats AI assistant: Latest recorded status: Marked delivered/;
    const first = await tick();
    assert.equal(first.status,200);
    assert.deepEqual(await first.json(),{completed:1,failed:0,skipped:0});
    await page.getByText(reply).waitFor({timeout:30_000});
    const repeated = await tick();
    assert.equal(repeated.status,200);
    assert.deepEqual(await repeated.json(),{completed:0,failed:0,skipped:0});
    assert.equal(await page.getByText(reply).count(),1);
    const other = await signedApi(fixture,fixture.users[ar ? 'customer_en' : 'customer_ar']);
    assert.deepEqual(await other('rpc/my_support_conversation',{p_case_id:receipt.case_id}),[]);
  } finally {
    try { if (enabled) sql(flagSql(false)); }
    finally {
      if (worker.exitCode === null) worker.kill('SIGTERM');
      await closed;
    }
  }
}
