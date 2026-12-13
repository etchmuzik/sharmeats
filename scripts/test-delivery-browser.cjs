const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const app = new URL(process.argv[2]);
const api = new URL(process.env.DELIVERY_QA_API_URL || 'http://127.0.0.1:54321');
for (const url of [app, api]) {
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
    'The browser and API must both use local HTTP origins');
}
const money = new Intl.NumberFormat('en-GB');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function browserSession(id, role, now) {
  const expiry = Math.floor(Date.parse(now) / 1000) + 3600;
  const user = {
    id, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {},
    factors: [{ id, factor_type: 'totp', status: 'verified' }],
  };
  // The fabricated signature is accepted only by our intercepted transport.
  const claims = { sub: id, role: user.role, aal: 'aal2', exp: expiry };
  const jwt = [encode({ alg: 'HS256', typ: 'JWT' }), encode(claims), encode('local fixture')].join('.');
  return { user, access_token: jwt, refresh_token: 'synthetic-refresh', expires_at: expiry, expires_in: 3600, token_type: 'bearer' };
}

async function displayedRows(region, columns) {
  const table = region.getByRole('table');
  await table.waitFor();
  const headings = await table.locator('thead th').allTextContents();
  const indices = columns.map(name => {
    const i = headings.indexOf(name);
    assert.ok(i >= 0, 'Missing displayed column ' + name);
    return i;
  });
  return table.locator('tbody tr').evaluateAll((rows, indices) =>
    rows.map(row => indices.map(i => row.cells[i].textContent.trim())), indices);
}

async function checkCounts(page, view) {
  const region = name => page.getByRole('region', { name, exact: true });
  const companies = view.report.companies;
  assert.deepEqual(await displayedRows(region('Orders by company'), ['Company','Placed','Completed','Cancelled']),
    companies.map(c => [c.company_name,c.placed,c.completed,c.cancelled].map(String)));
  assert.deepEqual(await displayedRows(region('Delivery companies'), ['Company','Registered','Completing drivers']),
    companies.map(c => [c.company_name,c.registered,c.active_drivers].map(String)));
  assert.deepEqual(await displayedRows(region('Completed deliveries'), ['Order','Driver','Company']),
    view.deliveries.slice(0,25).map(d => [d.order_reference, d.driver_name ?? 'Unassigned', d.company_name ?? 'Unassigned']));
}

async function checkCash(page, view, orderId) {
  const section = page.getByRole('region', { name: 'Delivery cash flow' });
  const table = section.getByRole('table').filter({ has: page.getByRole('columnheader', {name:'Closing cash', exact:true}) });
  const totals = table.getByRole('row', {name:/Total in selection/});
  await totals.waitFor();
  const columns = await table.locator('thead th').allTextContents();
  for (const [header, field] of [['Closing cash','closing'],['COD collected','collected'],['Hand-ins','handed_in']]) {
    const i = columns.indexOf(header);
    assert.ok(i > 0, 'Missing cash column ' + header);
    assert.equal(await totals.locator('td').nth(i-1).innerText(), money.format(view.cash.total[field]));
  }
  // A single order ID now backs multiple distinct entries, including a
  // prepaid sale with incomplete evidence held for reconciliation.
  const labels = {
    cod_collected: 'COD collection', hand_in: 'Driver hand-in', prepaid_sale: 'Delivered prepaid sale',
    earnings: 'Driver earnings', merchant_due: 'Restaurant accrual', commission: 'Restaurant commission',
    held_order: 'Order for review',
  };
  for (const [kind, label] of Object.entries(labels)) {
    const entry = view.cash.entries.find(e => e.kind === kind && (kind !== 'cod_collected' || e.order_id === orderId));
    assert.ok(entry, 'Missing SQL source entry for ' + kind);
    const record = section.locator('details')
      .filter({has:page.getByText(entry.source_id,{exact:true})})
      .filter({has:page.locator('summary').filter({hasText:label})});
    const summary = record.locator('summary');
    await summary.waitFor();
    assert.equal(await record.count(),1, 'Expected one source entry for ' + kind);
    await summary.click();
    assert.ok((await summary.innerText()).includes(money.format(entry.amount_egp)+' EGP'));
    if (entry.order_id) await record.getByText(entry.order_id,{exact:true}).first().waitFor();
  }
}

async function checkRole(browser, fixture, role, mode = 'standard') {
  const views = mode === 'analytics' ? [fixture.analytics] : fixture.views.filter(v => v.role === role);
  const context = await browser.newContext({ serviceWorkers:'block', viewport:{width:1440,height:1000} });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.clock.setFixedTime(new Date(fixture.now));
    const session = browserSession(fixture[role], role, fixture.now);
    await context.addInitScript(({key,session}) => localStorage.setItem(key,JSON.stringify(session)),
      {key:'sb-'+api.hostname.split('.')[0]+'-auth-token',session});
    const failures = [];
    const cashRequests = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === app.origin && ['GET','HEAD'].includes(request.method())) return route.continue();
      const reject = async () => { failures.push(request.method()+' '+url.origin+url.pathname); await route.abort(); };
      if (url.origin !== api.origin) return reject();
      const headers = { 'access-control-allow-origin':app.origin, 'access-control-allow-methods':'GET,POST,OPTIONS',
        'access-control-allow-headers':request.headers()['access-control-request-headers'] || '*', 'content-type':'application/json' };
      if (request.method() === 'OPTIONS') return route.fulfill({status:204,headers});
      const send = data => route.fulfill({status:200,headers,body:JSON.stringify(data)});
      if (request.method()==='GET' && url.pathname==='/auth/v1/user') return send(session.user);
      if (request.method()==='GET' && url.pathname==='/rest/v1/users') return send({role,display_name:'Journey '+role});
      if (request.method()!=='POST' || !url.pathname.startsWith('/rest/v1/rpc/')) return reject();
      const rpc = url.pathname.split('/').pop();
      if (rpc==='auth_role') return send(views[0].role);
      if (rpc==='my_ops_access') return send(mode === 'denied' ? fixture.denied : views[0].access);
      if (mode === 'denied') return reject();
      const args = request.postDataJSON() || {};
      const candidates = views.filter(v => v.company===args.p_company_id && v.driver===args.p_driver_id &&
        Date.parse(v.start)===Date.parse(args.p_start) && Date.parse(v.end)===Date.parse(args.p_end));
      if (rpc==='delivery_operations_report') {
        const view = candidates.find(v => v.grain===args.p_grain);
        return view ? send(view.report) : reject();
      }
      const view = candidates[0];
      if (rpc==='delivery_operations_deliveries' && view && args.p_limit===26 && args.p_offset===0) return send(view.deliveries);
      if (rpc==='delivery_cash_report') {
        cashRequests.push(args);
        if (role==='admin' && view && args.p_entries==='period' && args.p_offset===0) return send(view.cash);
      }
      return reject();
    });
    await context.routeWebSocket('**/*', ws => {
      const url=new URL(ws.url());
      if (url.host===app.host && url.pathname.startsWith('/_next/')) ws.connectToServer();
      else ws.close();
    });
    await page.goto(new URL('/delivery-operations',app).href,{waitUntil:'domcontentloaded',timeout:180_000});
    if (mode === 'denied') {
      await page.getByRole('heading', {name:'Staff access required'}).waitFor();
      assert.equal(await page.getByText('Manage delivery companies', {exact:true}).count(),0);
      assert.deepEqual(failures,[]);
      return;
    }
    if (mode === 'analytics') {
      await page.getByRole('heading',{name:'Delivery operations'}).waitFor();
      assert.equal(await page.getByRole('link',{name:'Delivery notifications'}).count(),0);
    }
    await checkCounts(page,views[0]);
    if (role==='admin') {
      const select = async (label,value,view) => {
        const loaded = page.waitForResponse(response => {
          if (new URL(response.url()).pathname!=='/rest/v1/rpc/delivery_operations_report' || response.request().method()!=='POST') return false;
          const a=response.request().postDataJSON();
          return a.p_company_id===view.company && a.p_driver_id===view.driver && a.p_grain===view.grain;
        });
        await page.getByRole('combobox',{name:label,exact:true}).selectOption(value);
        await loaded;
        await checkCounts(page,view);
      };
      await select('Delivery company',fixture.company,views[1]);
      await select('Driver',fixture.driver,views[2]);
      await checkCash(page,views[2],fixture.cod);
      await select('Group orders by','week',views[3]);
    } else {
      assert.equal(await page.getByRole('region',{name:'Delivery cash flow'}).count(),0);
      assert.equal(await page.getByRole('columnheader',{name:'Current contract commission'}).count(),0);
      assert.equal(cashRequests.length,0,'Dispatcher requested the finance report');
      assert.equal(await page.getByText('Manage delivery companies',{exact:true}).count(),0);
    }
    assert.deepEqual(failures,[], 'Unexpected browser requests');
  } finally { await context.close(); }
}

(async () => {
  let output='';
  for await (const part of process.stdin) output+=part;
  const prefix='DELIVERY_BROWSER_FIXTURE ';
  const line=output.split('\n').find(s => s.startsWith(prefix));
  assert.ok(line,'The rollback journey did not emit browser fixtures.');
  const fixture=JSON.parse(line.slice(prefix.length));
  const browser=await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_EXECUTABLE || undefined});
  try {
    await checkRole(browser,fixture,'admin');
    await checkRole(browser,fixture,'dispatcher');
    await checkRole(browser,fixture,'dispatcher','analytics');
    await checkRole(browser,fixture,'dispatcher','denied');
    console.log('Browser passed: order and roster counts, delivery details, company/driver/week filters, cash totals and source records, and dispatcher restrictions.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
