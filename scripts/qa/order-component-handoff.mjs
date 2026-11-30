// Fast browser fallback for the disposable handoff stack. Customer, restaurant and driver use
// their actual data modules. Merchant and dispatcher use their actual React components in a fixture shell.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = require(process.env.ESBUILD_MODULE || 'esbuild');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const apps = fileURLToPath(new URL('../../apps/', import.meta.url));
const deps = process.env.E2E_APPS_DEPS_ROOT || apps;
const output = process.env.E2E_COMPONENT_ARTIFACTS;
const id = index => 'e2e10000-0000-4000-8000-' + String(index).padStart(12,'0');
const src = {
  customer: ['customer', "import { ordersRepoSupabase } from './src/data/supabase/orders'; window.app = ordersRepoSupabase;"],
  restaurant: ['restaurant', "import { getOrder, advanceStatus } from './src/orders'; window.app = { getOrder, advanceStatus };"],
  driver: ['driver', "import { getMyDriver,getOffers,respondToOffer,fetchJob,advance,completeCodDelivery,collectCod } from './src/jobs'; window.app = { getMyDriver,getOffers,respondToOffer,fetchJob,advance,completeCodDelivery,collectCod };"],
  merchant: ['merchant-web', `import React from 'react'; import { createRoot } from 'react-dom/client';
    import { ToastProvider } from './src/app/Toast'; import { MerchantLanguageProvider } from './src/app/MerchantLanguage';
    import { OrderQueue } from './src/app/OrderQueue';
    window.mount = () => createRoot(document.getElementById('root')).render(<ToastProvider><MerchantLanguageProvider>
      <OrderQueue context={{restaurantId:'${id(1)}',restaurantName:'Handoff Kitchen',isOpen:true,staffRole:'manager'}} initialOrders={[]}/>
    </MerchantLanguageProvider></ToastProvider>);`],
  ops: ['admin-web', `import React from 'react'; import { createRoot } from 'react-dom/client';
    import { ToastProvider } from './src/app/Toast'; import { DispatchBoard } from './src/app/DispatchBoard';
    window.mount = () => createRoot(document.getElementById('root')).render(<ToastProvider>
      <DispatchBoard initialOrders={[]} initialDrivers={[]}/></ToastProvider>);`],
};

async function bundles() {
  const assets = new Map();
  for (const [role, [project, contents]] of Object.entries(src)) {
    const base = join(apps, project);
    const built = await build({ stdin: { contents, resolveDir: base, loader: 'tsx' }, bundle: true, write: false,
      nodePaths: [join(deps, project, 'node_modules')], platform: 'browser', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"', 'process.env.EXPO_PUBLIC_PAYMENTS_CARD_ENABLED': '"false"' },
      plugins: [{ name: 'session-client', setup(builder) {
        builder.onResolve({ filter: /^(?:@\/lib\/supabase\/client|\.\/client|\.\/supabase)$/ }, args => {
          if (args.path.startsWith('@') || /\/src\/(data\/supabase\/orders|orders|jobs)\.ts$/.test(args.importer)) {
            return { path: 'authorized-client', namespace: 'fixture' };
          }
        });
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const getSupabase = () => window.client; export const createSupabaseBrowserClient = getSupabase;',
        }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: join(base, 'src', args.path.slice(2) + '.ts') }));
      }}] });
    assets.set('/' + role + '.js', built.outputFiles[0].contents);
  }
  assets.set('/sdk.js', readFileSync(join(deps, 'admin-web/node_modules/@supabase/supabase-js/dist/umd/supabase.js')));
  return assets;
}

const assets = await bundles();
if (process.env.E2E_COMPONENT_BUILD_ONLY === '1') {
  console.log('PASS bundled candidate modules and React dashboards', [...assets.keys()].join(' '));
  process.exit(0);
}
const { url, anonKey, users } = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH,'utf8'));
const api = new URL(url).origin;
assert.equal(api, 'http://127.0.0.1:54321');
mkdirSync(output, { recursive: true });
const evidence = { scope: 'Loopback GoTrue and PostgREST in Chromium; actual customer/restaurant/driver data modules, actual merchant/dispatch React components in fixture shells', results: [], failures: [] };
const store = () => writeFileSync(join(output,'components.json'),JSON.stringify(evidence,null,2)+'\n');
const server = createServer((req,res) => {
  if (assets.has(req.url)) { res.setHeader('Content-Type','text/javascript'); res.end(assets.get(req.url)); return; }
  const role = req.url.slice(1);
  if (!Object.hasOwn(src,role)) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type','text/html;charset=utf-8');
  res.end('<main id="root"></main><script src="/sdk.js"></script><script src="/'+role+'.js"></script>');
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:'+server.address().port;
const browser = await chromium.launch({ headless:true, ...(process.env.E2E_CHROME_EXECUTABLE ? {executablePath:process.env.E2E_CHROME_EXECUTABLE} : {}) });

async function open(surface, auth, locale) {
  const context = await browser.newContext({ serviceWorkers:'block',locale:locale==='ar'?'ar-EG':'en-US' });
  await context.route('**/*',route => [origin,api].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  await page.goto(origin+'/'+surface);
  await page.evaluate(async ({ api, anonKey, user, locale }) => {
    localStorage.setItem('dispatch-language',locale);
    localStorage.setItem('sharmeats.merchant.language',locale);
    window.client=window.supabase.createClient(api,anonKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const session=await window.client.auth.signInWithPassword({ email:user.email,password:user.password });
    if(session.error || session.data.user.id !== user.id) throw Error('Component fixture login failed');
    window.mount?.();
  }, { api, anonKey, user:users[auth],locale });
  return page;
}

async function customerCheckout(page, locale) {
  return page.evaluate(async ({venue,meal,large,cheese,address,locale}) => {
    const quote=await window.app.quoteCheckout(venue,address,270,0);
    const notes=locale==='ar'?'بدون: Onion\nالصوص لوحده':'No: Onion\nSauce on the side';
    const line={itemId:meal,name:'Handoff meal',quantity:2,basePriceEgp:100,modifierChoices:[
      {modifierName:'Size',optionId:large,optionName:'Large',priceDeltaEgp:20},
      {modifierName:'Extras',optionId:cheese,optionName:'Cheese',priceDeltaEgp:15}],notes};
    const input={restaurantId:venue,restaurantName:'Handoff Kitchen',items:[line],address:{id:address},
      payment:{kind:'cash',label:'Cash on delivery'},tipEgp:0,deliveryFeeEgp:quote.deliveryFeeEgp,
      expectedTotalEgp:quote.totalEgp,idempotencyKey:crypto.randomUUID(),customerPhone:'+201000000000'};
    const first=await window.app.create(input), replay=await window.app.create(input);
    if(first.id!==replay.id || first.totalEgp!==quote.totalEgp || first.items[0].notes!==notes) throw Error('Customer order mismatch');
    return {orderId:first.id,shortCode:first.shortCode,totalEgp:first.totalEgp,notes};
  }, {venue:id(1),meal:id(2),large:id(3),cheese:id(4),address:id(locale==='ar'?6:7),locale});
}

async function assign(ops,rider,orderId,accept) {
  const driver=await rider.evaluate(async () => {
    const driver=await window.app.getMyDriver();
    const ping=await window.client.rpc('driver_ping',{p_lat:27.9107,p_lng:34.3305,p_status:'online'});
    if(ping.error)throw Error('Driver ping failed');
    return driver.id;
  });
  await ops.evaluate(async ({driver,orderId}) => {
    const sent=await window.client.rpc('assign_driver',{p_order_id:orderId,p_driver_id:driver});
    if(sent.error)throw Error('Dispatcher assignment failed');
  }, {driver,orderId});
  const offer=await rider.evaluate(async ({driver,orderId,accept}) => {
    const offers=await window.app.getOffers(driver);
    const offer=offers.find(candidate=>candidate.order_id===orderId);
    if(!offer)throw Error('Assigned order omitted from driver application');
    await window.app.respondToOffer(offer.id,accept);
    return offer.id;
  }, {driver,orderId,accept});
  return { driver,offer };
}

async function run(locale, record) {
  const [customer,restaurant,merchant,ops,a,b]=await Promise.all([
    open('customer','customer_'+locale,locale),open('restaurant','cook',locale),open('merchant','cook',locale),
    open('ops','ops',locale),open('driver','driver_a',locale),open('driver','driver_b',locale),
  ]);
  try {
    const receipt=await customerCheckout(customer,locale);
    Object.assign(record,receipt);
    record.steps.push('customer orders repository checkout and replay');store();
    const order=receipt.orderId;
    const incoming=await restaurant.evaluate(order=>window.app.getOrder(order),order);
    assert.equal(incoming.items[0].notes,receipt.notes);
    assert.equal(incoming.status,'placed');
    await restaurant.evaluate(order=>window.app.advanceStatus(order,'accepted'),order);
    record.steps.push('restaurant order module ticket and acceptance');store();
    const scoped=merchant.locator('#order-'+order);
    const dispatch=ops.locator('.dispatch-board article').filter({ has:ops.getByText(receipt.shortCode,{exact:true}) }).last();
    await dispatch.getByText('Handoff Kitchen',{exact:true}).waitFor();
    const ar=locale==='ar';
    for(const line of ['Size: Large','Extras: Cheese',...receipt.notes.split('\n')]) await scoped.getByText(line,{exact:false}).first().waitFor();
    await scoped.getByRole('button',{name:ar?'بدء التحضير':'Start preparing',exact:true}).click();
    await dispatch.getByText(ar?'قيد التجهيز':'Preparing',{exact:true}).waitFor();
    await scoped.getByRole('button',{name:ar?'الطلب جاهز':'Mark ready',exact:true}).click();
    await dispatch.getByText(ar?'جاهز':'Ready',{exact:true}).waitFor();
    await merchant.locator('.lane-ready #order-'+order).waitFor();
    for(const [name,p] of [['merchant',merchant],['dispatch',ops]]) await p.screenshot({path:join(output,name+'-'+locale+'.png')});
    record.steps.push('merchant component prepared and marked ready; dispatch component saw both transitions');store();
    record.declinedOffer=(await assign(ops,a,order,false)).offer;
    const second=await assign(ops,b,order,true);
    record.acceptedOffer=second.offer;
    record.driverId=second.driver;
    const delivery=await b.evaluate(async ({order,profile,amount}) => {
      const job=await window.app.fetchJob(order,profile);
      if(job?.id!==order || job.status!=='ready')throw Error('Driver application did not load the accepted job');
      await window.app.advance(order,'picked_up');
      await window.app.advance(order,'out_for_delivery');
      await window.app.completeCodDelivery(order,amount);
      await window.app.collectCod(order,amount);
      return window.app.fetchJob(order,profile);
    }, {order,profile:users.driver_b.id,amount:receipt.totalEgp});
    assert.equal(delivery.status,'delivered');
    assert.equal(delivery.payment_status,'paid');
    record.steps.push('driver offer and job application modules declined, accepted, picked up, delivered and collected cash');store();
    const key=randomUUID();
    const handIn=await ops.evaluate(async ({key,driver,order,amount}) => {
      const credits=await window.client.from('driver_cash_ledger').select('id,delta_egp').eq('ref_order_id',order);
      if(credits.error||credits.data.length!==1||credits.data[0].delta_egp!==amount)throw Error('Incorrect order cash ledger');
      const readBalances=async () => (await window.client.from('driver_cash_balance').select('balance_egp').eq('driver_id',driver).single().throwOnError()).data.balance_egp;
      const before=await readBalances();
      const args={p_request_id:key,p_driver_id:driver,p_amount_egp:amount,p_reason:'hand_in'};
      const first=await window.client.rpc('record_cash_entry_once',args).throwOnError();
      const replay=await window.client.rpc('record_cash_entry_once',args).throwOnError();
      const after=await readBalances();
      if(first.data!==replay.data || before-after!==amount || after!==replay.data)throw Error('Incorrect replayed hand-in');
      return {collectionId:credits.data[0].id,before,after};
    }, {key,driver:second.driver,order,amount:receipt.totalEgp});
    record.handIn={requestId:key,...handIn};
    const final=await customer.evaluate(id=>window.app.get(id),order);
    assert.equal(final.status,'delivered');assert.equal(final.paymentStatus,'paid');
    await scoped.waitFor({state:'detached'});
    await dispatch.waitFor({state:'detached'});
    record.steps.push('customer receipt paid; terminal order left both active dashboard components; cash hand-in reconciled');
    record.passed=true;store();
  } finally {
    await Promise.all([customer,restaurant,merchant,ops,a,b].map(page=>page.context().close()));
  }
}

try {
  for(const locale of ['ar','en']) {
    const record={locale,steps:[]};evidence.results.push(record);
    try { await run(locale,record); console.log('PASS actual modules and dashboard components',locale); }
    catch(error) {
      const detail=String(error.message).split('\n').slice(0,3).join(' ');
      console.error('FAIL components',locale,detail);
      evidence.failures.push({locale,lastPassed:record.steps.at(-1)??'none'});
      process.exitCode=1;store();
    }
  }
} finally {
  await browser.close();server.close();store();
}
