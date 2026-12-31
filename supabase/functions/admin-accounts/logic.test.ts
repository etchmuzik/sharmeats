import { assert, assertEquals } from 'jsr:@std/assert@1';
import { classifyOnboardError, classifyRpcError, egyptianMobile, ownerLoginEmail, parseLoginTarget, parseOnboard, parseRider, riderLoginEmail, temporaryPassword } from './logic.ts';

Deno.test('parseRider accepts a rider without email and builds a login from the phone', () => {
  const r = parseRider({ name: ' Omar ', phone: '+20 100 123 4567', vehicle: 'motorbike', plate: 'ABC 123' });
  assert(r.ok);
  if (!r.ok) return;
  assertEquals(r.value.name, 'Omar');
  assertEquals(r.value.email, null);
  assertEquals(riderLoginEmail(r.value), '01001234567@sharmeats.com');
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

Deno.test('one Egyptian mobile has one login, including Arabic and international input', () => {
  for (const phone of ['01001234567', '1001234567', '201001234567', '٠١٠٠ ١٢٣ ٤٥٦٧', '۰۰۲۰۱۰۰۱۲۳۴۵۶۷', '+20 (100) 123-4567']) {
    const r = parseRider({ name: 'Omar', phone });
    assert(r.ok);
    assertEquals(r.value.phone, '+201001234567');
    assertEquals(riderLoginEmail(r.value), '01001234567@sharmeats.com');
  }
  for (const phone of ['02001234567', '+441001234567', '01001234567xx', '01301234567', '010012345678', '++201001234567']) {
    assertEquals(egyptianMobile(phone), null);
  }
  // A user name we make up is never accepted as somebody's own email.
  for (const email of ['rider-2@riders.sharmeats.online', '01000000000@sharmeats.com']) {
    assertEquals(parseRider({ name: 'Omar', phone: '01001234567', email }), { ok: false, error: 'invalid_email' });
  }
});

Deno.test('temporaryPassword is 12 unambiguous characters', () => {
  for (let i = 0; i < 50; i++) {
    const p = temporaryPassword();
    assertEquals(p.length, 12);
    assert(!/[01OIl]/.test(p), p);
  }
});

Deno.test('parseLoginTarget needs a record, and a person for a restaurant', () => {
  const id = '0b6f1c1e-2a3b-4c5d-8e9f-001122334455';
  assertEquals(parseLoginTarget({ kind: 'driver', record_id: id }), { kind: 'driver', recordId: id, profileId: null });
  assertEquals(parseLoginTarget({ kind: 'restaurant', record_id: id, profile_id: id }), { kind: 'restaurant', recordId: id, profileId: id });
  for (const body of [{ kind: 'restaurant', record_id: id }, { kind: 'admin', record_id: id }, { kind: 'driver', record_id: 'x' }, { kind: 'driver', record_id: id, profile_id: 'x' }, {}]) {
    assertEquals(parseLoginTarget(body), null);
  }
});

Deno.test('classifyRpcError names the refusals the dashboard explains', () => {
  assertEquals(classifyRpcError({ message: 'MFA_REQUIRED: ...' }), { status: 403, error: 'mfa_required' });
  assertEquals(classifyRpcError({ message: 'NOT_AUTHORIZED' }), { status: 403, error: 'not_admin' });
  assertEquals(classifyRpcError({ message: 'RIDER_PHONE_EXISTS' }), { status: 409, error: 'rider_phone_exists' });
  assertEquals(classifyRpcError({ message: 'NOT_ELIGIBLE' }), { status: 409, error: 'not_eligible' });
  assertEquals(classifyRpcError({ message: 'other' }), { status: 500, error: 'failed' });
});

Deno.test('parseOnboard links an existing listing with only the owner and proof', () => {
  const r = parseOnboard({ owner_name: ' Hany ', owner_phone: '0100 123 4567', proof: 'Met at counter, CR 4411',
    restaurant_id: '0b6f1c1e-2a3b-4c5d-8e9f-001122334455' });
  assert(r.ok);
  if (!r.ok) return;
  assertEquals(r.value.ownerRole, 'owner');
  assertEquals(r.value.name, null);
  assertEquals(r.value.payout, null);
  assertEquals(ownerLoginEmail(r.value.ownerPhone), 'owner-201001234567@owners.sharmeats.online');
});

Deno.test('parseOnboard needs name, zone and location for a new restaurant', () => {
  const base = { owner_name: 'Hany', owner_phone: '01001234567', proof: 'Met at counter' };
  assertEquals(parseOnboard({ ...base, zone: 'naama', lat: 27.9, lng: 34.3 }), { ok: false, error: 'invalid_restaurant_name' });
  assertEquals(parseOnboard({ ...base, name: 'Koshary', lat: 27.9, lng: 34.3 }), { ok: false, error: 'zone_required' });
  assertEquals(parseOnboard({ ...base, name: 'Koshary', zone: 'naama' }), { ok: false, error: 'location_required' });
  assertEquals(parseOnboard({ ...base, name: 'Koshary', zone: 'naama', address: '12 King Street', lat: 27.9 }), { ok: false, error: 'location_required' });
  const addressOnly = parseOnboard({ ...base, name: 'Koshary', zone: 'naama', address: '12 King Street' });
  assertEquals(addressOnly.ok && [addressOnly.value.address, addressOnly.value.lat, addressOnly.value.lng], ['12 King Street', null, null]);
  const r = parseOnboard({ ...base, name: 'Koshary', zone: 'naama', lat: 27.9, lng: 34.3 });
  assert(r.ok);
  if (r.ok) assertEquals(r.value.phone, '+201001234567');
});

Deno.test('parseOnboard refuses weak proof, bad roles and bad payout', () => {
  const base = { owner_name: 'Hany', owner_phone: '01001234567', proof: 'Met at counter',
    restaurant_id: '0b6f1c1e-2a3b-4c5d-8e9f-001122334455' };
  assertEquals(parseOnboard({ ...base, proof: 'ok' }), { ok: false, error: 'proof_required' });
  assertEquals(parseOnboard({ ...base, owner_role: 'admin' }), { ok: false, error: 'invalid_role' });
  assertEquals(parseOnboard({ ...base, restaurant_id: 'x' }), { ok: false, error: 'restaurant_not_found' });
  assertEquals(parseOnboard({ ...base, payout_method: 'wallet', payout_holder: 'Hany', payout_wallet: '123' }), { ok: false, error: 'payout_required' });
  assertEquals(parseOnboard({ ...base, payout_method: 'bank', payout_holder: 'Hany', payout_bank_name: 'CIB', payout_iban: 'EG12' }), { ok: false, error: 'payout_required' });
  const w = parseOnboard({ ...base, payout_method: 'wallet', payout_holder: 'Hany', payout_wallet: '0101 111 2222' });
  assert(w.ok);
  if (w.ok) assertEquals(w.value.payout?.wallet, '+201011112222');
});

Deno.test('classifyOnboardError names the database refusal', () => {
  assertEquals(classifyOnboardError({ message: 'ALREADY_CLAIMED' }), { status: 409, error: 'already_claimed' });
  assertEquals(classifyOnboardError({ message: 'MFA_REQUIRED' }).error, 'mfa_required');
});

Deno.test('parseOnboard takes a grocery or pharmacy only as a new shop', () => {
  const base = { owner_name: 'Hany', owner_phone: '01001234567', proof: 'Met at counter', name: 'Corner Shop', zone: 'naama', address: '12 King Street' };
  const food = parseOnboard(base), shop = parseOnboard({ ...base, service: 'pharmacy' });
  assert(food.ok && food.value.service === null);
  assert(shop.ok && shop.value.service === 'pharmacy' && shop.value.name === 'Corner Shop');
  for (const service of ['food', 'shop', '', 7]) assertEquals(parseOnboard({ ...base, service }), { ok: false, error: 'invalid_service' });
  assertEquals(parseOnboard({ ...base, service: 'grocery', restaurant_id: '2b7e7f2e-1111-4111-8111-111111111111' }), { ok: false, error: 'invalid_service' });
  assertEquals(classifyOnboardError({ message: 'INVALID_SERVICE' }), { status: 409, error: 'invalid_service' });
});
