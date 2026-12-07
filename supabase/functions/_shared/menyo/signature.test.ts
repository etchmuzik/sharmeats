import { assertEquals } from 'jsr:@std/assert@1';
import { computeSignature, parseSignatureHeader, signatureHeader, verifySignature } from './signature.ts';

// Shared contract vectors — the identical table is in menyo-pro
// src/server/services/sharmeats/__tests__/signature.test.ts.
const VECTOR_SECRET = 'whsec_test_vector_0123456789abcdef0123456789abcdef'; // gitleaks:allow — public contract test vector, not a credential
const VECTORS = [
  { timestamp: '1765000000', body: '{"id":"evt_test_1","type":"order.placed"}', hex: '937c7a6cee8ee5c8758a58e56e8b97835d875a5acc24c551646d515a1f4ff732' },
  { timestamp: '1765000300', body: '', hex: 'be4a6f200d252f33439d86c7c5fbb655aa16d4a8b7ca7511175c1cb0ea0c6840' },
];

Deno.test('HMAC contract vectors match Menyo byte for byte', async () => {
  for (const v of VECTORS) {
    assertEquals(await computeSignature(VECTOR_SECRET, v.timestamp, v.body), v.hex);
    assertEquals(await signatureHeader(VECTOR_SECRET, v.timestamp, v.body), `v1=${v.hex}`);
  }
});

Deno.test('verifySignature accepts valid, rejects tampering, skew and missing config', async () => {
  const secret = 's'.repeat(40);
  const body = '{"a":1}';
  const ts = '1765000000';
  const header = await signatureHeader(secret, ts, body);
  assertEquals(await verifySignature({ secrets: [secret], timestamp: ts, signature: header, rawBody: body, nowSec: 1765000299 }), { ok: true });
  assertEquals((await verifySignature({ secrets: [secret], timestamp: ts, signature: header, rawBody: body + ' ', nowSec: 1765000000 })).ok, false);
  assertEquals((await verifySignature({ secrets: [secret], timestamp: ts, signature: header, rawBody: body, nowSec: 1765000301 })).ok, false);
  assertEquals((await verifySignature({ secrets: [secret], timestamp: '1765000001', signature: header, rawBody: body, nowSec: 1765000000 })).ok, false);
  assertEquals(await verifySignature({ secrets: [], timestamp: ts, signature: header, rawBody: body }), { ok: false, code: 'SIGNATURE_NOT_CONFIGURED' });
  assertEquals((await verifySignature({ secrets: ['n'.repeat(40), secret], timestamp: ts, signature: header, rawBody: body, nowSec: 1765000000 })).ok, true);
  assertEquals(parseSignatureHeader(`v1=zz, v0=${'a'.repeat(64)}, v1=${'A'.repeat(64)}`), ['a'.repeat(64)]);
});
