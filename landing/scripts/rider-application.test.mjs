import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { mobileNumber, freshReceipt, validReceipt, receiptFrom, validStatus, statusText } from '../src/app/(existing)/drive/riderApplicationModel.ts';

test('Egyptian mobile normalization matches local, international and Arabic numerals', () => {
  for (const number of ['01000000000', '+20 100 000 0000', '00201000000000', '٠١٠٠٠٠٠٠٠٠٠', '۰۱۰۰۰۰۰۰۰۰۰']) assert.equal(mobileNumber(number), '+201000000000');
  for (const number of ['0100000000', '+971500000000', '01300000000', 'text01000000000']) assert.equal(mobileNumber(number), null);
});
test('private keys have 256 random bits and travel in URL fragments only', () => {
  const key = freshReceipt(webcrypto);
  assert.ok(validReceipt(key)); assert.notEqual(freshReceipt(webcrypto), key);
  assert.equal(receiptFrom(key), key);
  assert.equal(receiptFrom(`https://sharmeats.com/drive/?lang=ar#receipt=${key}`), key);
  assert.equal(receiptFrom(`https://sharmeats.com/drive/?receipt=${key}`), null);
  assert.equal(receiptFrom('00000000'), null);
});
test('onboarding acceptance is distinct from verified delivery eligibility', () => {
  assert.ok(validStatus('approved')); assert.ok(validStatus('onboarding')); assert.ok(validStatus('verified'));
  assert.match(statusText.approved.en[1], /not yet eligible/);
  assert.match(statusText.verified.en[1], /dispatch/);
  assert.equal(validStatus({ status: 'approved' }), false);
});
