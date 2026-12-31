const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const { release } = require('../src/data/driver-android-release.json');
const apk = release && `/app/sharm-eats-driver-${release.version}-${release.build}.apk`;
// Run only against the local CI-fixture export; the synthetic API is intercepted.
const host=process.env.RIDER_FIXTURE_ORIGIN || 'http://127.0.0.1:48929';
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(host)) throw Error('Use a loopback static fixture server');
const CORS={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS','content-type':'application/json'};
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROME_PATH ? {executablePath:process.env.PLAYWRIGHT_CHROME_PATH} : {})});
 try {
 const records=new Map(); const outbound=[]; let failedOnce=false, firstReceipt; let count=0; const errs=[];
 const api=async route=>{
  const req=route.request(); const endpoint=new URL(req.url()).pathname.split('/').pop();
  if(req.method()==='OPTIONS') return route.fulfill({status:204,headers:CORS});
  const payload=req.postDataJSON();
  if(endpoint==='submit_rider_application') {
   count++; assert.equal(payload.p_phone,'+201000000000'); assert.equal(payload.p_consent,true); assert.match(payload.p_receipt,/^[a-f0-9]{64}$/);
   if(!failedOnce){ failedOnce=true; firstReceipt=payload.p_receipt; records.set(firstReceipt,'new'); return route.fulfill({status:503,headers:CORS,body:JSON.stringify({message:'Synthetic lost response'})}); }
   assert.equal(payload.p_receipt,firstReceipt);
  }
  const value=records.get(payload.p_receipt)??null;
  return route.fulfill({status:200,headers:CORS,body:JSON.stringify(value)});
 };
 const guarded=async route=>{const url=route.request().url();if(url.startsWith(host+'/'))return route.continue();if(url.startsWith('https://sharmeats-tracking-ci.invalid/'))return api(route);outbound.push(new URL(url).origin);return route.abort();};
 const context=await browser.newContext({...devices['iPhone 13'], locale:'ar-EG'});
 await context.route('**/*',guarded);
 const page=await context.newPage();page.on('pageerror',error=>errs.push(error.message));page.on('request',req=>{if(!req.url().startsWith(host)&&!req.url().startsWith('https://sharmeats-tracking-ci.invalid/'))outbound.push(new URL(req.url()).origin)});
 await page.goto(host+'/drive/?lang=ar',{waitUntil:'networkidle'});
 // Signing up is the first choice; leaving a number is for people without a WhatsApp code.
 assert.equal(await page.locator('[data-drive=join]').getAttribute('href'),'/join/?lang=ar&for=driver');
 assert.equal(await page.locator('#rider-name').count(),0);
 await page.locator('[data-drive=number]').click(); await page.waitForSelector('#rider-name');
 assert.equal(await page.locator('main').getAttribute('dir'),'rtl');
 await page.getByRole('link',{name:'نزّل من آب ستور ↗'}).waitFor();
 assert.equal(await page.locator('[data-driver-download=ios]').getAttribute('href'),'https://apps.apple.com/eg/app/sharm-eats-driver/id6777379638');
 assert.equal(await page.locator('[data-driver-download=android-help]').count(),apk?0:1);
 assert.deepEqual(await page.locator('a[href*=".apk"]').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),apk?[apk]:[]);
 assert.equal(await page.locator('a[href*="play.google.com"],a[href*="testflight.apple.com"],a[href*="expo.dev"]').count(),0);
 assert.equal(await page.evaluate(()=>innerWidth===document.documentElement.scrollWidth),true);
 await page.locator('#rider-name').fill('اسم تجريبي');await page.locator('#rider-phone').fill('٠١٠٠٠٠٠٠٠٠٠');await page.locator('#rider-area').selectOption('naama');await page.locator('#rider-vehicle').selectOption('motorbike');await page.locator('input[type=checkbox]').check();
 await page.locator('button[type=submit]').click();await page.locator('.drive-error').waitFor();
 assert.equal(await page.locator('.drive-error').isVisible(),true);
 await page.locator('button[type=submit]').click();await page.waitForSelector('#private-link');assert.equal(records.size,1);assert.equal(count,2);
 const link=await page.locator('#private-link').inputValue();assert.equal(new URL(link).hash,'#receipt='+firstReceipt);assert.equal(new URL(link).search,'?lang=ar');
 assert.equal(await page.locator('main').innerText().then(x=>x.includes('تم استلام طلبك')),true);
 records.set(firstReceipt,'approved');await page.getByRole('button',{name:'حدّث حالة الطلب'}).click();await page.getByText('تم قبول طلب الانضمام').waitFor();

 await page.reload({waitUntil:'networkidle'});await page.getByText('تم قبول طلب الانضمام').waitFor();
 const other=await browser.newContext({...devices['iPhone 13'],locale:'en-GB'});await other.route('**/*',guarded);const p=await other.newPage();p.on('pageerror',error=>errs.push(error.message));
 await p.goto(link.replace('?lang=ar','?lang=en'),{waitUntil:'networkidle'});await p.getByText('Accepted for onboarding',{exact:true}).waitFor();
 assert.equal(new URL(p.url()).hash,'');assert.equal(await p.locator('main').getAttribute('dir'),'ltr');assert.equal(await p.locator('main').innerText().then(x=>!x.includes('اسم تجريبي')),true);
 await p.getByRole('button',{name:'Check another application'}).click();await p.locator('#rider-receipt').fill('invalid');await p.getByRole('button',{name:'Check status'}).click();await p.locator('.drive-error').waitFor();
 await p.getByRole('button',{name:'Back to my saved status'}).click();
 await p.getByText('Accepted for onboarding',{exact:true}).waitFor();
 p.once('dialog',d=>d.accept());
 await p.getByRole('button',{name:'Start a different application'}).click();
 await p.waitForSelector('[data-drive=join]');
 assert.equal(await p.evaluate(()=>localStorage.getItem('sharmeats.rider-application.receipt.v1')),null);
 assert.equal(errs.length,0,errs.join('\n'));
 const fresh=await browser.newContext({...devices['iPhone 13']});await fresh.route('**/*',guarded);const en=await fresh.newPage();await en.goto(host+'/drive/?lang=en#driver-downloads',{waitUntil:'networkidle'});assert.equal(new URL(en.url()).hash,'#driver-downloads');await en.waitForSelector('[data-drive=join]');await en.getByRole('link',{name:'Download on the App Store ↗'}).waitFor();assert.equal(await en.locator('[data-driver-download=ios]').getAttribute('href'),'https://apps.apple.com/eg/app/sharm-eats-driver/id6777379638');assert.equal(await en.locator('main').getAttribute('dir'),'ltr');assert.equal(await en.evaluate(()=>innerWidth===document.documentElement.scrollWidth),true);
 // The Android step on real phone widths, in both languages. The workflow puts a stand-in file at the APK's address.
 for(const [lang,label] of [['ar','نزّل للأندرويد'],['en','Download for Android']]) for(const width of [320,360,412,820]) {
  const android=await browser.newContext({...devices['Pixel 7'],viewport:{width,height:800},acceptDownloads:true});await android.route('**/*',guarded);
  const phone=await android.newPage();phone.on('pageerror',error=>errs.push(error.message));
  await phone.goto(host+`/drive/?lang=${lang}#driver-downloads`,{waitUntil:'networkidle'});await phone.waitForSelector('[data-drive=join]');
  if(apk){
   const button=phone.locator('[data-driver-download=android]');assert.ok((await button.innerText()).includes(label));
   const box=await button.boundingBox();assert.ok(box.height>=44&&box.x>=0&&box.x+box.width<=width);
   assert.equal(await phone.locator('.drive-install li').count(),3);
   // Check the rendered edge. The Android version itself stays left-to-right.
   const version=await phone.locator('.drive-download-version').evaluate(line=>{
    const range=document.createRange();
    range.selectNodeContents(line);
    const text=range.getBoundingClientRect(), box=line.getBoundingClientRect();
    return {dir:getComputedStyle(line).direction,left:text.left-box.left,right:box.right-text.right};
   });
   assert.equal(version.dir,'ltr');
   assert.ok(Math.abs(lang==='ar'?version.right:version.left)<2,`${lang} ${width}px version alignment`);
   const [download]=await Promise.all([phone.waitForEvent('download'),button.click()]);assert.equal(download.suggestedFilename(),apk.split('/').pop());
   await phone.locator('.drive-integrity summary').click();assert.ok(await phone.getByText(release.sha256).isVisible());
  }
  assert.equal(await phone.evaluate(()=>innerWidth===document.documentElement.scrollWidth),true,`${lang} ${width}px overflow`);
  if(process.env.RIDER_SCREENS) await phone.locator('#driver-downloads').screenshot({path:`${process.env.RIDER_SCREENS}/${lang}-${width}.png`});
  await android.close();
 }
 assert.equal(errs.length,0,errs.join('\n'));
 assert.deepEqual(outbound,[]);
 console.log('Arabic and English 390px, no overflow/page errors, synthetic lost response with same receipt and one actual mock record, status refresh and reload, new-device private link, invalid alternate lookup preserves the confirmed receipt, explicit new application clears it, no PII echoed, no third-party network requests: passed. No live API calls.');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exit(1)});
