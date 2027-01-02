import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';

// Run against a synthetic urgent case, an unrelated account chat, and a
// signed-in admin. The caller supplies a disposable loopback API and page.
export async function verifyOperatorSupport({ page, origin, apiOrigin, locale, orderCode, customerName, evidenceDir }) {
  assert.ok(['localhost','127.0.0.1'].includes(new URL(apiOrigin).hostname));
  const ar = locale === 'ar';
  const t = (en, arabic) => ar ? arabic : en;
  const button = (en, arabic) => page.getByRole('button', { name: t(en,arabic), exact: true });
  await page.goto(origin + '/support');
  const main = page.locator('main[lang="' + locale + '"][dir="' + (ar ? 'rtl' : 'ltr') + '"]');
  await main.getByRole('navigation', { name: t('Inbox views','نوع المحادثة'), exact: true }).waitFor();
  const pick = () => page.getByRole('button').filter({ hasText: t('Food safety','سلامة الطعام') }).filter({ hasText: '#' + orderCode });
  await pick().click();
  await page.getByText(t('First response due (Cairo)','موعد أول رد (القاهرة)'),{exact:true}).waitFor();
  await page.getByText(t('Resolution due (Cairo)','موعد الحل (القاهرة)'),{exact:true}).waitFor();
  await button('Claim case','استلام البلاغ').click();
  const draft = page.getByRole('textbox',{name:t('Reply to customer','رد على العميل')});
  await draft.fill('QA support reviewed ' + orderCode);
  const rpc = apiOrigin + '/rest/v1/rpc/reply_to_support_inbox';
  let request, messageId;
  await page.route(rpc, async route => {
    request = route.request().postDataJSON();
    const accepted = await route.fetch();
    assert.ok(accepted.ok());
    messageId = await accepted.json();
    await route.abort('failed');
  }, { times: 1 });
  await button('Send reply','إرسال الرد').click();
  await page.getByRole('alert').filter({hasText:t('could not be confirmed','تعذّر تأكيد الإجراء')}).waitFor();
  assert.equal(await draft.inputValue(),'QA support reviewed ' + orderCode);
  const [replay] = await Promise.all([page.waitForResponse(r => r.url() === rpc && r.request().method() === 'POST'), button('Send reply','إرسال الرد').click()]);
  assert.ok(replay.ok());
  assert.equal(replay.request().postDataJSON().p_request_id,request.p_request_id);
  assert.equal(await replay.json(),messageId);
  const history = page.getByRole('region',{name:t('Message history','سجل الرسائل')});
  await history.getByText('#' + orderCode + ' QA support reviewed ' + orderCode, { exact:true }).waitFor();
  assert.equal(await history.getByText(/General fixture/).count(),0);
  await page.locator('summary').click();
  await page.getByLabel(t('Outcome','النتيجة'),{exact:true}).selectOption('explained');
  assert.equal(await button('Resolve case','حل البلاغ').isEnabled(),false);
  await page.getByLabel(t('Action taken','الإجراء المتخذ'),{exact:true}).fill('QA: incident procedure completed.');
  if (evidenceDir) await page.screenshot({path: evidenceDir + '/operator-support-' + locale + '.png', fullPage: true});
  await button('Resolve case','حل البلاغ').click();
  await page.locator('nav button[aria-pressed="true"]').filter({hasText: t('Resolved cases','البلاغات المحلولة')}).waitFor();
  await page.getByText('QA: incident procedure completed.',{exact:true}).waitFor();
  await draft.waitFor({state: 'detached'});
  await button('General chat','المحادثات العامة').click();
  await page.getByRole('button').filter({hasText:customerName}).filter({hasText:'General fixture'}).click();
  await history.getByText(/General fixture/).waitFor();
  assert.equal(await history.getByText(/QA support reviewed/).count(),0);
  await draft.fill('General response ' + orderCode);
  const [general] = await Promise.all([page.waitForResponse(r => r.url() === rpc && r.request().method() === 'POST'),button('Send reply','إرسال الرد').click()]);
  assert.ok(general.ok());
  assert.equal(general.request().postDataJSON().p_case_id,null);
  return { locale, orderCode, caseId: request.p_case_id, confirmedReply: messageId };
}

// RFC 6238, SHA-1 with a 30-second window, as used by the local GoTrue authenticator.
function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.toUpperCase().replace(/=+$/,'')].map(c => {
    const i=alphabet.indexOf(c); assert.ok(i>=0); return i.toString(2).padStart(5,'0');
  }).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte,2)));
  const counter=Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',key).update(counter).digest();
  const value=digest.readUInt32BE(digest.at(-1)&15)&0x7fffffff;
  return String(value%1000000).padStart(6,'0');
}

export function signedDashboardAdmin(fixture) {
  return signedDashboardStaff(fixture, fixture.users.support_admin);
}

export async function signedDashboardDispatcher(fixture) {
  const verified = await signedDashboardStaff(fixture, fixture.users.ops);
  const { sb, data } = verified;
  const access = await data(sb.rpc('my_ops_access'), 'Verify dispatcher access');
  assert.equal(access.role, 'dispatcher');
  assert.equal(access.mfa_satisfied, true);
  assert.ok(access.capabilities.includes('dispatch_orders'));
  const snapshot = await data(sb.rpc('dispatch_purchase_status'), 'Check dispatcher purchase holds');
  assert.equal(snapshot.can_open, false);
  return verified;
}

async function signedDashboardStaff(fixture, account) {
  const api=new URL(fixture.url);
  assert.equal(api.origin,'http://127.0.0.1:54321');
  const { createClient }=createRequire(new URL('../../apps/admin-web/package.json',import.meta.url))('@supabase/supabase-js');
  const sb=createClient(api.origin,fixture.anonKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  async function data(result,stage) {
    const response=await result;
    assert.ok(!response.error,stage+' failed ('+(response.error?.code||response.error?.status||'unknown')+')');
    return response.data;
  }
  await data(sb.auth.signInWithPassword({email:account.email,password:account.password}),'Synthetic staff sign-in');
  const factor=await data(sb.auth.mfa.enroll({factorType:'totp',friendlyName:'Disposable browser fixture'}),'Authenticator enrollment');
  const challenge=await data(sb.auth.mfa.challenge({factorId:factor.id}),'Authenticator challenge');
  await data(sb.auth.mfa.verify({factorId:factor.id,challengeId:challenge.id,code:totp(factor.totp.secret)}),'Authenticator verification');
  const level=await data(sb.auth.mfa.getAuthenticatorAssuranceLevel(),'Read assurance level');
  assert.equal(level.currentLevel,'aal2');
  const {session}=await data(sb.auth.getSession(),'Get verified session');
  assert.equal(session.user.id,account.id);
  return { sb, session, data };
}

export async function verifyOperatorSupportRun({browser,origin,fixture,output,admin}) {
  const api=new URL(fixture.url);
  assert.equal(api.origin,'http://127.0.0.1:54321');
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  const { sb, session, data }=admin;
  const results=[];
  for(const locale of ['ar','en']) {
    const active=await data(sb.rpc('support_operator_queue',{p_view:'active',p_offset:0}),'Read active cases');
    const cases=active.filter(row=>row.customer_id===fixture.users['customer_'+locale].id&&row.reason_code==='food_safety');
    assert.equal(cases.length,1); assert.equal(cases[0].priority,'urgent'); assert.ok(cases[0].order_code);
    const storageState={cookies:[],origins:[{origin,localStorage:[
      {name:'sb-127-auth-token',value:JSON.stringify(session)},
      {name:'dispatch-language',value:locale},
    ]}]};
    const ctx=await browser.newContext({storageState,viewport:{width:1280,height:900},locale:locale==='ar'?'ar-EG':'en-GB',
      serviceWorkers:'block',permissions:[]});
    try {
      await ctx.route('**/*',route=>{
        const url=new URL(route.request().url());
        return [origin,api.origin].includes(url.origin)||['data:','blob:'].includes(url.protocol)?route.continue():route.abort();
      });
      const page=await ctx.newPage();
      const row=await verifyOperatorSupport({page,origin,apiOrigin:api.origin,locale,orderCode:cases[0].order_code,
        customerName:cases[0].customer_name,evidenceDir:output});
      assert.equal(row.caseId,cases[0].case_id);
      results.push({role:'support_admin',...row});
      console.log('PASS operator support',locale);
    } finally {await ctx.close();}
  }
  return results;
}
