import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INQUIRY, INQUIRY_KINDS, inquiryStatus, kindFrom, validInquiry } from '../src/app/(existing)/join/joinModel.ts';

test('each closed service has a stable link and words in both languages', () => {
  assert.equal(new Set(INQUIRY_KINDS.map(kind => INQUIRY[kind].link)).size, INQUIRY_KINDS.length);
  for (const kind of INQUIRY_KINDS) {
    assert.equal(kindFrom(INQUIRY[kind].link), kind);
    for (const lang of ['en', 'ar']) assert.ok(INQUIRY[kind].name[lang] && INQUIRY[kind].note[lang]);
  }
  for (const other of [null, '', 'restaurant', 'driver', 'admin', 'home-cook', '__proto__']) assert.equal(kindFrom(other), null);
});
test('a leaving-your-number reply never reads as approval', () => {
  for (const status of ['new', 'contacted', 'closed']) {
    assert.ok(validInquiry({ kind: 'grocery', status }));
    assert.doesNotMatch(inquiryStatus[status].en.join(' '), /approved|accepted/i);
  }
  for (const other of ['new', null, undefined, { status: 'new' }, { kind: 'grocery', status: 'approved' }, { kind: 'driver', status: 'new' }]) assert.equal(validInquiry(other), false);
});
test('the page and the database offer the same kinds', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/327_partner_inquiries.sql', import.meta.url), 'utf8');
  const listed = [...sql.matchAll(/in \(('hotel_group'[^)]*)\)/g)].map(match => match[1].replace(/'/g, '').split(','));
  assert.equal(listed.length, 2);
  for (const kinds of listed) assert.deepEqual(kinds, [...INQUIRY_KINDS]);
});
