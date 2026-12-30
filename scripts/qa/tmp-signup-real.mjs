// TEMPORARY: whole restaurant sign-up against a disposable local Supabase.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
const { chromium, webkit, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE);
const out = process.env.SIGNUP_SCREENS; mkdirSync(out, { recursive: true });
const origin = 'http://localhost:3911', mail = 'http://127.0.0.1:54324';
const log = line => { console.log(line); appendFileSync(out + '/../log.txt', line + '\n'); };
const sql = q => execFileSync('psql', ['-X', '-qtA', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres', '-c', q], { env: { ...process.env, PGPASSWORD: 'postgres' }, encoding: 'utf8' }).trim();
const admin = sql(`insert into auth.users(id,email,email_confirmed_at,aud,role,instance_id) values (gen_random_uuid(),'signup-admin@example.com',now(),'authenticated','authenticated','00000000-0000-0000-0000-000000000000') returning id`).split('\n')[0];
sql(`update public.users set role='admin' where id='${admin}'`);
const asAdmin = q => sql(`begin; select set_config('request.jwt.claims','{"sub":"${admin}","role":"authenticated","aal":"aal2"}',true); ${q}; commit;`);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQaSgQT45iAGIgCwAZoAPRWv9bCgAAAABJRU5ErkJggg==', 'base64');
const T = {
  en: { create: 'Create account', notListed: "My restaurant isn't listed", findMine: 'Find my restaurant', name: 'Restaurant name', phone: 'Contact phone (+20…)', next: 'Continue', area: 'Area', address: 'Address', later: 'Add later', submit: 'Submit application', box: /paste a Google Maps link/, find: 'Show', save: 'Save the location', saved: 'Location saved.', holder: 'Registered account holder', wallet: 'Egyptian mobile wallet for payouts', send: 'Submit payout details', paid: 'Payout details received.', review: /under review/i, board: 'Order board', search: /name, street or area/, full: 'Your full name', mine: /Your phone/, claim: 'Send claim', pending: /is being checked/, unlock: /unlock after/, required: /Required/, claimPaid: /submitted for review/ },
  ar: { create: 'إنشاء حساب', notListed: 'مطعمي غير موجود', findMine: 'ابحث عن مطعمي', name: 'اسم المطعم', phone: 'رقم التواصل (‎+20…)', next: 'متابعة', area: 'المنطقة', address: 'العنوان', later: 'أضفها لاحقًا', submit: 'إرسال الطلب', box: /الصق رابط خرائط جوجل/, find: 'عرض', save: 'حفظ الموقع', saved: 'تم حفظ الموقع.', holder: 'اسم صاحب الحساب المسجّل', wallet: 'رقم محفظة الموبايل المصرية لاستلام المستحقات', send: 'إرسال بيانات الاستلام', paid: 'تم استلام بيانات صرف المستحقات.', review: /قيد المراجعة/, board: 'لوحة الطلبات', search: /اسم المطعم أو الشارع أو المنطقة/, full: 'الاسم بالكامل', mine: /رقم هاتفك/, claim: 'إرسال الطلب', pending: /جارٍ مراجعة طلب/, unlock: /سيتاح رفع المستندات/, required: /مطلوب/, claimPaid: /أُرسلت بيانات الدفع/ },
};
const big = page => page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 1600; const p = c.getContext('2d'), d = p.createImageData(1600, 1600); for (let i = 0; i < d.data.length; i += 65536) crypto.getRandomValues(d.data.subarray(i, i + 65536)); for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255; p.putImageData(d, 0, 0); return c.toDataURL('image/png').split(',')[1]; }).then(b => Buffer.from(b, 'base64'));
const refusal = q => { try { asAdmin(q); return 'NOT REFUSED'; } catch (e) { return String(e.stderr || e.message).match(/ERROR:\s*(\S+)/)?.[1]; } };
async function confirmLink(email) {
  for (let i = 0; i < 40; i++) {
    const found = await fetch(`${mail}/api/v1/search?query=${encodeURIComponent('to:' + email)}`).then(r => r.json(), () => null);
    if (found?.messages?.length) {
      const full = await fetch(`${mail}/api/v1/message/${found.messages[0].ID}`).then(r => r.json());
      return (full.HTML + full.Text).match(/https?:\/\/[^"'\s<>]+\/verify[^"'\s<>]+/)[0].replaceAll('&amp;', '&');
    }
    await delay(250);
  }
  throw new Error('no confirmation email');
}
async function run(engine, device, label, locale, kind) {
  const t = T[locale], browser = await engine.launch(), email = `${label}-${locale}-${kind}@example.com`;
  const context = await browser.newContext({ ...devices[device], locale: locale === 'ar' ? 'ar-EG' : 'en-GB' });
  await context.route(u => u.hostname === 'tile.openstreetmap.org', r => r.fulfill({ contentType: 'image/png', body: png }));
  const page = await context.newPage(); let step = 'start', taps = 0, fields = 0;
  const bad = []; page.on('response', r => { if (r.status() >= 400) bad.push(`${step}: ${r.status()} ${new URL(r.url()).pathname}`); });
  page.on('pageerror', e => bad.push(`${step}: ${e.message}`));
  const press = async n => { taps++; await page.getByRole('button', { name: n, exact: true }).click(); };
  const type = async (l, v) => { fields++; await (typeof l === 'string' && l[0] === '#' ? page.locator(l) : page.getByLabel(l, { exact: typeof l === 'string' })).fill(v); };
  const shot = n => page.screenshot({ path: `${out}/${label}-${locale}-${kind}-${n}.png`, fullPage: true });
  const uid = () => sql(`select id from auth.users where email='${email}'`);
  try {
    step = 'account'; await page.goto(`${origin}/signup/`); await page.getByRole('button', { name: t.create, exact: true }).waitFor();
    await type('#email', email); await type('#password', 'fixture-Passw0rd'); await press(t.create);
    step = 'email'; const link = await confirmLink(email); taps++; await page.goto(link);
    step = 'first screen'; await page.getByRole('button', { name: t.notListed, exact: true }).waitFor({ timeout: 20000 }); await shot('1-first');
    let rid;
    if (kind === 'new') {
      await press(t.notListed);
      step = 'form'; await type(t.name, `Fixture ${label} ${locale}`); await type(t.phone, '01000000000'); await press(t.next);
      await page.getByLabel(t.area, { exact: true }).selectOption('naama'); fields++; await type(t.address, '12 King Street'); await press(t.next);
      await press(t.later); await press(t.next); taps++; await page.getByRole('checkbox').check(); await press(t.submit);
      step = 'status'; await page.getByLabel(t.box).waitFor({ timeout: 20000 });
      log(`  ${label} ${locale} applied after ${fields} fields and ${taps} taps`); await shot('2-status');
      rid = sql(`select restaurant_id from merchant_staff where profile_id='${uid()}'`);
      const row = () => sql(`select onboarding_status||' active='||is_active||' address='||coalesce(address,'none')||' payout='||coalesce(payout_method||'/'||payout_holder||'/'||payout_wallet,'none')||' pin='||coalesce(st_astext(geo::geometry),'none') from restaurants where id='${rid}'`);
      log('  row after applying: ' + row()); assert.match(row(), /payout=none pin=none$/);
      step = 'pin'; await page.getByLabel(t.box).fill('27.9133, 34.3267'); await press(t.find); await press(t.save); await page.getByText(t.saved, { exact: true }).waitFor();
      step = 'documents'; const photo = await big(page);
      for (let i = 0; i < 3; i++) {
        await page.locator('input[type=file]').nth(i).setInputFiles({ name: 'IMG.png', mimeType: 'image/png', buffer: i ? png : photo });
        for (let k = 0; sql(`select count(*) from kyc_documents where subject_id='${rid}'`) !== String(i + 1); k++) { assert.ok(k < 60, `document ${i + 1} never arrived`); await delay(250); }
      }
      log(`  a ${(photo.length / 1048576).toFixed(1)} MB photo was stored as ` + sql(`select (o.metadata->>'mimetype')||' '||(o.metadata->>'size') from storage.objects o join kyc_documents d on d.storage_path=o.name where d.subject_id='${rid}' order by d.created_at limit 1`));
      assert.ok(Number(sql(`select o.metadata->>'size' from storage.objects o join kyc_documents d on d.storage_path=o.name where d.subject_id='${rid}' order by d.created_at limit 1`)) > 100000);
      asAdmin(`select public.review_kyc_document(id,true) from public.kyc_documents where subject_id='${rid}'`);
      sql(`insert into menu_sections(restaurant_id,name,sort_order) values ('${rid}','Mains',0)`);
      sql(`insert into menu_items(restaurant_id,section_id,name,price_egp,sort_order) select '${rid}',id,'Koshary',95,0 from menu_sections where restaurant_id='${rid}'`);
      const no = refusal(`select public.approve_restaurant('${rid}','approve')`); log(`  approve without payout: ${no}; ${row()}`); assert.equal(no, 'PAYOUT_REQUIRED');
      step = 'payout'; await type(t.holder, 'Fixture Owner'); await type(t.wallet, '٠١٠٠٠٠٠٠٠٠٠'); await press(t.send); await page.getByText(t.paid, { exact: true }).waitFor(); await shot('3-complete');
      assert.match(row(), /payout=wallet\/Fixture Owner\/\S+ pin=POINT/);
      step = 'approval';
      log('  checklist ' + sql(`begin; select set_config('request.jwt.claims','{"sub":"${uid()}","role":"authenticated"}',true); select public.partner_onboarding_checklist('${rid}'); commit;`).split('\n').at(-1));
      asAdmin(`select public.approve_restaurant('${rid}','approve')`); log('  approved: ' + row());
    } else {
      sql(`update restaurants set is_active=false where id in (select id from restaurants r where vertical_id='food' and not exists(select from merchant_staff s where s.restaurant_id=r.id))`);
      step = 'claim search'; await press(t.findMine); await type(t.search, locale === 'ar' ? 'خليج نعمة' : 'naama');
      const row = page.locator('ul button').first(); await row.waitFor(); await delay(600); await shot('2-search'); taps++; await row.click();
      step = 'claim form'; await type(t.full, 'Fixture Owner'); await type(t.mine, '01000000000'); taps++; await page.getByRole('checkbox').check(); await press(t.claim);
      await page.getByText(t.pending).waitFor({ timeout: 15000 }); await page.getByText(t.unlock).waitFor();
      log(`  ${label} ${locale} claimed after ${fields} fields and ${taps} taps`); await shot('3-pending');
      const claim = sql(`select id from restaurant_claims where profile_id='${uid()}'`); rid = sql(`select restaurant_id from restaurant_claims where id='${claim}'`);
      asAdmin(`select public.admin_verify_claim_authority('${claim}','seen in person')`);
      step = 'claim documents'; await page.reload(); await page.getByText(t.required).first().waitFor({ timeout: 15000 });
      for (let i = 0; i < 3; i++) { await page.locator('input[type=file]').first().setInputFiles({ name: 'IMG.png', mimeType: 'image/png', buffer: png }); await page.waitForFunction(([s, n]) => (document.body.innerText.match(new RegExp(s, 'gi')) ?? []).length >= n, [t.review.source, i + 1], { timeout: 15000 }); }
      step = 'claim payout'; await type(t.holder, 'Fixture Owner'); await type(t.wallet, '01000000000'); await press(t.send); await page.getByText(t.claimPaid).waitFor(); await shot('4-evidence');
      step = 'claim approval'; asAdmin(`select public.review_kyc_document(id,true) from public.kyc_documents where subject_id='${rid}' and status='pending'`);
      if (sql(`select count(*) from menu_items where restaurant_id='${rid}' and is_available and price_egp>0`) === '0') {
        sql(`insert into menu_sections(restaurant_id,name,sort_order) values ('${rid}','Mains',0)`);
        sql(`insert into menu_items(restaurant_id,section_id,name,price_egp,sort_order) select '${rid}',id,'Koshary',95,0 from menu_sections where restaurant_id='${rid}' limit 1`);
      }
      asAdmin(`select * from public.admin_decide_restaurant_claim('${claim}',true)`);
    }
    step = 'dashboard'; await page.reload(); await page.getByRole('heading', { name: t.board, exact: true }).waitFor({ timeout: 20000 }); await shot('9-dashboard');
    log(`PASS ${label} ${locale} ${kind}${bad.length ? ' | errors seen: ' + bad.join('; ') : ''}`);
    return true;
  } catch (e) {
    await shot('FAILED').catch(() => {});
    log(`FAIL ${label} ${locale} ${kind} at "${step}": ${String(e.message).split('\n').slice(0, 5).join(' / ')} | ${bad.join('; ')}`);
    return false;
  } finally { await browser.close(); }
}
const server = spawn('python3', ['-m', 'http.server', '3911', '--bind', '127.0.0.1', '--directory', 'apps/merchant-web/out'], { stdio: 'ignore' });
await delay(1500);
try {
  for (const [e, d, l] of [[chromium, 'Pixel 7', 'android'], [webkit, 'iPhone 13', 'iphone']])
    for (const locale of ['ar', 'en']) for (const kind of ['new', 'claim']) await run(e, d, l, locale, kind);
} finally { server.kill(); }
