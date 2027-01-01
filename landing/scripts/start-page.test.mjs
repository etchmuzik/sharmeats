import test from 'node:test';
import assert from 'node:assert/strict';
import { linkFrom, loginFrom, phoneOf } from '../src/app/(existing)/start/startModel.ts';

const token = 'a1b2'.repeat(10);
test('a private link is read only from the part after the #', () => {
  assert.deepEqual(linkFrom(`#driver=${token}`), { kind: 'driver', token });
  assert.deepEqual(linkFrom(`restaurant=${token}`), { kind: 'restaurant', token });
  for (const bad of ['', '#driver=', `#admin=${token}`, `#driver=${token}x`, `#driver=${token.toUpperCase()}`, `?driver=${token}`]) assert.equal(linkFrom(bad), null);
});
test('a self-signup keeps its original service and the driver review decision together', () => {
  for (const waits of [0, 1]) {
    assert.deepEqual(linkFrom(`#driver=${token}&join=driver&waits=${waits}`), { kind: 'driver', token, join: 'driver', waits: !!waits });
  }
  assert.equal(linkFrom(`#driver=${token}&join=driver`).waits, true);
  for (const join of ['restaurant', 'pharmacy', 'grocery']) {
    assert.deepEqual(linkFrom(`#restaurant=${token}&join=${join}`), { kind: 'restaurant', token, join });
  }
  for (const bad of [`#driver=${token}&join=restaurant`, `#driver=${token}&waits=0`, `#restaurant=${token}&join=driver`, `#driver=${token}&join=driver&waits=2`]) assert.equal(linkFrom(bad), null);
});
test('half an answer is never shown as a login', () => {
  assert.deepEqual(loginFrom({ name: 'Omar', login: 'a@b.co', password: 'pw', kind: 'driver' }), { name: 'Omar', login: 'a@b.co', password: 'pw' });
  for (const bad of [null, {}, { login: 'a@b.co' }, { login: '', password: 'pw' }, { login: 'a@b.co', password: 5 }]) assert.equal(loginFrom(bad), null);
});
test('each phone gets its own download first', () => {
  assert.equal(phoneOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'ios');
  assert.equal(phoneOf('Mozilla/5.0 (Linux; Android 15; Pixel 7)'), 'android');
});
