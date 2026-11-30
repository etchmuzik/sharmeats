import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';

export async function verifyCustomerMenuStock({ page, metro, fixture, locale, output }) {
  const kitchen = await signedApi(fixture, fixture.users.cook);
  const meal = 'e2e10000-0000-4000-8000-000000000002';
  const cheese = 'e2e10000-0000-4000-8000-000000000004';
  const stock = params => kitchen('rpc/merchant_set_modifier_option_available', { p_option_id:cheese, ...params });
  const ar = locale === 'ar';
  const surcharge = amount => ar
    ? new Intl.NumberFormat('ar-EG', { style:'currency', currency:'EGP', maximumFractionDigits:0 }).format(amount)
    : 'EGP ' + amount;
  const note = ar ? 'الصوص على جنب من فضلك' : 'Please pack the sauce separately';
  const expiry = new Date(Date.now()+16_000).toISOString();
  try {
    await stock({p_available:false,p_restock_at:expiry});
    const path = '/item/' + meal;
    await page.goto(metro.url+path,{waitUntil:'domcontentloaded'});
    await page.getByText('Cheese · ' + (ar ? 'غير متاح حاليًا' : 'Unavailable right now'),{exact:true}).waitFor();
    const cheeseChoice = page.getByRole('checkbox',{name:'Extras: Cheese, +' + surcharge(15),exact:true});
    assert.equal(await cheeseChoice.count(),0);
    const large = page.getByRole('radio',{name:'Size: Large, +' + surcharge(20),exact:true});
    await large.click();
    const instructions = page.getByLabel(ar ? 'تعليمات خاصة' : 'Special instructions',{exact:true});
    await instructions.fill(note);
    const after = page.waitForResponse(response => response.url().includes('/rest/v1/modifier_options?') &&
      response.status()===200 && Date.now() >= Date.parse(expiry),{timeout:45_000});
    await Promise.all([after,cheeseChoice.waitFor({timeout:45_000})]);
    assert.equal(await large.getAttribute('aria-checked'),'true');
    assert.equal(await instructions.inputValue(),note);
    assert.equal(new URL(page.url()).pathname,path);
    await cheeseChoice.click();
    assert.equal(await cheeseChoice.getAttribute('aria-checked'),'true');
    const [confirmed] = await kitchen('modifier_options?'+new URLSearchParams({id:'eq.'+cheese,select:'id,option_in_stock'}));
    assert.equal(confirmed.option_in_stock,true);
    await page.screenshot({path:resolve(output,'customer-live-restock-'+locale+'.png')});
    writeFileSync(resolve(output,'customer-live-restock-'+locale+'.json'), JSON.stringify({
      locale,pausedOptionHidden:true,restoredWithoutNavigation:true,selectionAndNotePreserved:true,cookReadback:true,
    },null,2)+'\n');
  } finally {
    await stock({p_available:true});
  }
}
