import { assert, assertEquals } from 'jsr:@std/assert@1';
import { classifyRpcError, parseOwner, parseRider, riderLoginEmail, temporaryPassword } from './logic.ts';

Deno.test('parseRider accepts a rider without email and builds a login from the phone', () => {
  const r = parseRider({ name: ' Omar ', phone: '+20 100 123 4567', vehicle: 'motorbike', plate: 'ABC 123' });
  assert(r.ok);
  if (!r.ok) return;
  assertEquals(r.value.name, 'Omar');
  assertEquals(r.value.email, null);
  assertEquals(riderLoginEmail(r.value), 'rider-201001234567@riders.sharmeats.online');
});

Deno.test('parseRider keeps a given email, lower-cased', () => {
  const r = parseRider({ name: 'Omar', phone: '01001234567', email: 'Omar@Example.com' });
  assert(r.ok);
  if (r.ok) assertEquals(riderLoginEmail(r.value), 'omar@example.com');
});

Deno.test('parseRider refuses bad input', () => {
  assertEquals(parseRider({ name: 'O', phone: '01001234567' }), { ok: false, error: 'invalid_name' });
  assertEquals(parseRider({ name: 'Omar', phone: '123' }), { ok: false, error: 'invalid_phone' });
  assertEquals(parseRider({ name: 'Omar', phone: '01001234567', email: 'nope' }), { ok: false, error: 'invalid_email' });
  assertEquals(parseRider({ name: 'Omar', phone: '01001234567', vehicle: 'truck' }), { ok: false, error: 'invalid_vehicle' });
});

Deno.test('parseOwner needs an email and a restaurant id', () => {
  assertEquals(parseOwner({ email: 'x', restaurant_id: '5040b5f6-5d30-5854-bde6-c55803ab048f' }), { ok: false, error: 'invalid_email' });
  assertEquals(parseOwner({ email: 'a@b.co', restaurant_id: 'x' }), { ok: false, error: 'invalid_restaurant' });
  assert(parseOwner({ email: 'A@b.co', restaurant_id: '5040b5f6-5d30-5854-bde6-c55803ab048f' }).ok);
});

Deno.test('temporaryPassword is 12 unambiguous characters', () => {
  for (let i = 0; i < 50; i++) {
    const p = temporaryPassword();
    assertEquals(p.length, 12);
    assert(!/[01OIl]/.test(p), p);
  }
});

Deno.test('classifyRpcError names the refusals the dashboard explains', () => {
  assertEquals(classifyRpcError({ message: 'MFA_REQUIRED: ...' }), { status: 403, error: 'mfa_required' });
  assertEquals(classifyRpcError({ message: 'NOT_AUTHORIZED' }), { status: 403, error: 'not_admin' });
  assertEquals(classifyRpcError({ message: 'REFUSING_TO_DEMOTE_OPERATOR: x' }), { status: 409, error: 'operator_account' });
  assertEquals(classifyRpcError({ message: 'other' }), { status: 500, error: 'failed' });
});
