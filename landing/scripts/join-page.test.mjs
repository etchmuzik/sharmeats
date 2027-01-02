import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { choice, INQUIRY, INQUIRY_KINDS, inquiryStatus, kindFrom, listedFrom, REFUSED, SIGNUP_KINDS, startFrom, validInquiry } from '../src/app/(existing)/join/joinModel.ts';

test('each kind has a stable link and words in both languages', () => {
  assert.equal(new Set(INQUIRY_KINDS.map(kind => INQUIRY[kind].link)).size, INQUIRY_KINDS.length);
  for (const kind of INQUIRY_KINDS) {
    assert.equal(kindFrom(INQUIRY[kind].link), kind);
    for (const lang of ['en', 'ar']) assert.ok(INQUIRY[kind].name[lang] && INQUIRY[kind].note[lang]);
  }
  for (const kind of SIGNUP_KINDS) { assert.equal(kindFrom(choice(kind).link), kind); for (const lang of ['en', 'ar']) assert.ok(choice(kind).name[lang] && choice(kind).note[lang]); }
  for (const other of [null, '', 'admin', 'private-chef', '__proto__']) assert.equal(kindFrom(other), null);
});
test('a leaving-your-number reply never reads as approval', () => {
  for (const status of ['new', 'contacted', 'closed']) {
    assert.ok(validInquiry({ kind: 'grocery', status }));
    assert.doesNotMatch(inquiryStatus[status].en.join(' '), /approved|accepted/i);
  }
  for (const other of ['new', null, undefined, { status: 'new' }, { kind: 'grocery', status: 'approved' }, { kind: 'driver', status: 'new' }]) assert.equal(validInquiry(other), false);
});
test('the page and the database offer the same kinds', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/326_partner_inquiries.sql', import.meta.url), 'utf8');
  const listed = [...sql.matchAll(/in \(('home_cook'[^)]*)\)/g)].map(match => match[1].replace(/'/g, '').split(','));
  assert.equal(listed.length, 2);
  for (const kinds of listed) assert.deepEqual(kinds, [...INQUIRY_KINDS]);
});
test('every partner has a short link in both languages', () => {
  const rules = [...readFileSync(new URL('../public/.htaccess', import.meta.url), 'utf8').matchAll(/^\s*RewriteRule (\^(?:ar\/)?join\S*) (\S+) \[R=302,L\]$/gm)];
  const follow = path => { for (const [, from, to] of rules) { const hit = path.match(new RegExp(from)); if (hit) return to.replace('$1', hit[1] ?? ''); } return null; };
  for (const [lang, prefix] of [['en', ''], ['ar', 'ar/']]) for (const slash of ['', '/']) {
    for (const kind of INQUIRY_KINDS) assert.equal(follow(`${prefix}join/${INQUIRY[kind].link}${slash}`), `/join/?lang=${lang}&for=${INQUIRY[kind].link}`);
    for (const kind of ['driver', 'restaurant']) assert.equal(follow(`${prefix}join/${kind}${slash}`), `/join/?lang=${lang}&for=${kind}`);
    assert.equal(follow(`${prefix}join/admin${slash}`), null);
  }
  assert.equal(follow('join/'), null); // the page itself
  assert.equal(follow('ar/join/'), '/join/?lang=ar');
});
test('only an answer the start page can open leads there', () => {
  const token = 'a1b2'.repeat(10);
  for (const waits of [false, true]) assert.deepEqual(startFrom({ kind: 'driver', token, waits }), { kind: 'driver', token, waits });
  for (const waits of [undefined, null, 'false', 0]) assert.equal(startFrom({ kind: 'driver', token, waits }).waits, true);
  for (const bad of [null, {}, { kind: 'admin', token }, { kind: 'driver', token: 'x' }, { kind: 'restaurant' }]) assert.equal(startFrom(bad), null);
});
test('only names and areas of prepared listings reach the page', () => {
  assert.deepEqual(listedFrom({ places: [{ name: 'Fixture Grill House', area: 'naama' }, { name: 5 }, null] }), [{ name: 'Fixture Grill House', area: 'naama' }]);
  for (const bad of [null, {}, { places: 'x' }]) assert.deepEqual(listedFrom(bad), []);
});
test('the page has words for every refusal of the sign-up function', () => {
  const logic = readFileSync(new URL('../../supabase/functions/partner-join/logic.ts', import.meta.url), 'utf8');
  const codes = [...logic.slice(logic.indexOf('REFUSALS'), logic.indexOf('as const')).matchAll(/'([A-Z_]+)'/g)].map(match => match[1].toLowerCase());
  assert.ok(codes.length > 5);
  // The page never sends a map position, and the other one can only follow a login made elsewhere.
  for (const code of codes.filter(code => code !== 'geo_out_of_area' && code !== 'not_eligible')) assert.ok(REFUSED[code]?.en && REFUSED[code]?.ar, code);
});
