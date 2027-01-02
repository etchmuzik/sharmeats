// The whole way on a phone, against the local stack: an admin accepts a driver
// and presses one button, the driver opens the link, sees the login and signs
// in. Then the same for a restaurant. Made-up people, nothing is sent.
// Needs login-links-stack.mjs --serve, the website on 31400 and the admin
// dashboard on 31402. Pictures go to OUT.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const OUT = process.env.OUT ?? '/tmp/login-links';
const SITE = 'http://127.0.0.1:31400', ADMIN = 'http://127.0.0.1:31402';
const boss = JSON.parse(readFileSync(process.env.STACK_READY, 'utf8').split('\n').find(line => line.startsWith('{')));
const sql = q => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtqv', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
mkdirSync(OUT, { recursive: true });

const code = secret => {
  const bits = [...secret.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const signIn = (email, password) => fetch(`${boss.gateway}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: process.env.ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
const fits = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling');
const picture = (page, name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
/** The private link inside the WhatsApp message, opened on the local website. */
const localLink = async button => {
  const chat = new URL(await button.getAttribute('href'));
  assert.equal(chat.hostname, 'wa.me');
  const link = /https:\/\/sharmeats\.com\/start\/\S+/.exec(chat.searchParams.get('text'))[0];
  return { chat, link: link.replace('https://sharmeats.com', SITE) };
};

const WORDS = {
  ar: { show: 'اعرض بيانات الدخول', again: 'الرابط بتاعك لسه شغّال', ended: 'الرابط ده انتهى', email: 'البريد الإلكتروني', password: 'كلمة المرور' },
  en: { show: 'Show my login', again: 'Your link still works', ended: 'This link has ended', email: 'Email address', password: 'Password' },
};
/** Opens a link as its owner would, on a bad connection first, and signs in. */
async function useLink(browser, link, lang, device, name) {
  const words = WORDS[lang];
  const context = await browser.newContext({ ...devices[device], permissions: device === 'Pixel 7' ? ['clipboard-read', 'clipboard-write'] : [] });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let calls = 0;
  await page.route('**/functions/v1/partner-start', route => { if (route.request().method() === 'POST' && ++calls === 1) return route.abort(); return route.continue(); });
  await page.goto(link.replace(/lang=\w+/, `lang=${lang}`), { waitUntil: 'networkidle' });
  const show = page.getByRole('button', { name: words.show });
  await show.waitFor();
  assert.equal(calls, 0, 'opening the page asks for nothing');
  assert.equal(new URL(page.url()).hash, '', 'the secret leaves the address bar');
  assert.equal(await page.locator('main').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
  await fits(page); await picture(page, `${name}-1-before`);
  await show.click();
  await page.getByText(words.again).waitFor();
  await show.click();
  const email = await page.getByLabel(words.email).inputValue(), first = await page.getByLabel(words.password).inputValue();
  for (const label of [words.email, words.password]) assert.ok(await page.getByLabel(label).evaluate(e => e.scrollHeight <= e.clientHeight && e.scrollWidth <= e.clientWidth), 'the whole login shows');
  if (device === 'Pixel 7') {
    await page.locator('.start-field button').nth(1).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), first);
  }
  await fits(page);
  // Pictures of the made-up login only.
  await picture(page, `${name}-2-login`);
  // The phone dropped the page while the app installed.
  await page.reload({ waitUntil: 'networkidle' });
  await show.click();
  await page.getByLabel(words.password).waitFor();
  const second = await page.getByLabel(words.password).inputValue();
  assert.equal(second, first, 'the same password as before, so a screenshot stays right');
  assert.equal((await signIn(email, second)).status, 200);
  await page.goto(link, { waitUntil: 'networkidle' });
  if (!new URL(link).searchParams.get('lang').startsWith(lang)) await page.getByRole('button', { name: lang === 'ar' ? 'العربية' : 'English', exact: true }).click();
  await show.click();
  await page.getByRole('heading', { name: words.ended }).waitFor();
  await fits(page); await picture(page, `${name}-3-ended`);
  assert.deepEqual(errors, []);
  await context.close();
  return email;
}

const browser = await chromium.launch({ headless: true });
try {
  const desk = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await desk.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
  await page.locator('#ops-email').fill(boss.email); await page.locator('#ops-password').fill(boss.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('#ops-code').fill(code(boss.secret));
  await page.locator('#ops-code').press('Enter');
  await page.waitForURL(url => !url.pathname.startsWith('/login'));

  // Drivers: accept, one press, the message.
  const people = [['ar', 'Pixel 7', 'سائق تجريبي'], ['en', 'iPhone 13', 'Fixture Driver']];
  for (const [i, [lang, device, name]] of people.entries()) {
    const phone = `+20109${String(Number(boss.run) + i).padStart(7, '0').slice(-7)}`;
    sql(`insert into public.driver_applications(full_name,phone,city,vehicle,status) values('${name}','${phone}','naama','motorbike','new')`);
    await page.goto(`${ADMIN}/riders`, { waitUntil: 'networkidle' });
    const request = page.getByRole('article').filter({ hasText: name });
    await request.getByRole('button', { name: 'Met them in person' }).click();
    if (i === 0) await picture(page, 'admin-1-request');
    await request.getByRole('button', { name: 'Accept driver' }).click();
    const send = page.getByRole('link', { name: 'Send in Arabic' });
    await send.waitFor();
    await fits(page); if (i === 0) await picture(page, 'admin-2-ready');
    const { chat, link } = await localLink(send);
    assert.equal(chat.pathname, `/${phone.slice(1)}`);
    const email = await useLink(browser, link, lang, device, `driver-${lang}`);
    assert.equal(email, `0${phone.slice(3)}@sharmeats.com`);
    await page.getByRole('button', { name: 'Refresh', exact: true }).last().click();
    await page.getByText('Before their first delivery they still send: National ID, Driving licence, Vehicle registration.').first().waitFor();
  }
  await picture(page, 'admin-3-status');
  // A new link, then the login on the spot, for someone already signed in.
  await page.getByRole('button', { name: 'New login link for Fixture Driver' }).click();
  await page.getByRole('button', { name: 'They are with me: show the login here' }).click();
  const shown = page.locator('dd');
  await shown.first().waitFor();
  await picture(page, 'admin-4-here');
  assert.equal((await signIn(await shown.nth(0).innerText(), await shown.nth(1).innerText())).status, 200);

  // A restaurant nobody can sign in for yet.
  const place = sql(`select id from public.restaurants r where not is_active and vertical_id='food' and merchant_type='third_party' and onboarding_status='live'
    and not exists(select from public.merchant_staff s where s.restaurant_id=r.id) order by id desc limit 1`);
  await page.goto(`${ADMIN}/menu?restaurant=${place}`, { waitUntil: 'networkidle' });
  await page.getByLabel('Owner’s name').fill('Fixture Owner');
  await page.getByLabel('Owner’s mobile').fill(`0108${String(boss.run).slice(-7)}`);
  await page.getByLabel('How you checked them (no ID numbers)').fill('Met at the counter');
  await page.getByRole('button', { name: 'Generate login' }).click();
  const ownerSend = page.getByRole('link', { name: 'Send in Arabic' });
  await ownerSend.waitFor(); await fits(page);
  await useLink(browser, (await localLink(ownerSend)).link, 'ar', 'iPhone 13', 'restaurant-ar');
  await page.goto(`${ADMIN}/menu?restaurant=${place}`, { waitUntil: 'networkidle' });
  await page.getByText('Has signed in.').waitFor();
  await page.getByRole('button', { name: /^New login link for/ }).click();
  await ownerSend.waitFor();
  await useLink(browser, (await localLink(ownerSend)).link, 'en', 'Pixel 7', 'restaurant-en');

  // Sign-up links to share, on both queues.
  for (const [path, target] of [['/riders', 'https://sharmeats.com/ar/join/driver'], ['/onboarding', 'https://sharmeats.com/ar/join/restaurant']]) {
    await page.goto(ADMIN + path, { waitUntil: 'networkidle' });
    if (path === '/onboarding') await page.getByRole('button', { name: /Manage invitations/ }).click();
    const share = page.getByRole('link', { name: 'WhatsApp in Arabic' });
    await share.waitFor();
    assert.ok(new URL(await share.getAttribute('href')).searchParams.get('text').includes(target));
    await fits(page); await picture(page, `admin-share${path.replace('/', '-')}`);
  }
  console.log('Logins and links work on phone screens in both languages.');
} catch (error) {
  for (const context of browser.contexts()) for (const [i, p] of context.pages().entries()) await p.screenshot({ path: `${OUT}/failed-${i}.png`, fullPage: true }).catch(() => {});
  throw error;
} finally { await browser.close(); }
