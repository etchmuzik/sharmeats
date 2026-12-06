/**
 * HMAC request signing between SharmEats and Menyo (both directions).
 *
 *   signed string = "<unix seconds>.<raw request body>"
 *   signature     = hex(HMAC-SHA256(secret, signed string))
 *   header        = "v1=<signature>"  (a comma-separated list is accepted)
 *
 * Identical algorithm and test vectors in menyo-pro
 * src/server/services/sharmeats/signature.ts. Change both or neither
 * (docs/MENYO-INTEGRATION.md §2).
 */
export const SIGNATURE_SCHEME = 'v1';
export const TIMESTAMP_TOLERANCE_SEC = 300;

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function computeSignature(secret: string, timestamp: string, rawBody: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(`${timestamp}.${rawBody}`));
  return toHex(mac);
}

export async function signatureHeader(secret: string, timestamp: string, rawBody: string): Promise<string> {
  return `${SIGNATURE_SCHEME}=${await computeSignature(secret, timestamp, rawBody)}`;
}

export function parseSignatureHeader(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SIGNATURE_SCHEME}=`))
    .map((part) => part.slice(SIGNATURE_SCHEME.length + 1))
    .filter((hex) => /^[0-9a-f]{64}$/i.test(hex))
    .map((hex) => hex.toLowerCase());
}

/** Length-independent of where the first difference is. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type SignatureFailure =
  | 'SIGNATURE_NOT_CONFIGURED'
  | 'SIGNATURE_MISSING'
  | 'TIMESTAMP_INVALID'
  | 'TIMESTAMP_OUT_OF_RANGE'
  | 'SIGNATURE_INVALID';

export async function verifySignature(input: {
  secrets: string[];
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  rawBody: string;
  nowSec?: number;
}): Promise<{ ok: true } | { ok: false; code: SignatureFailure }> {
  if (input.secrets.length === 0) return { ok: false, code: 'SIGNATURE_NOT_CONFIGURED' };
  const provided = parseSignatureHeader(input.signature);
  if (!input.timestamp || provided.length === 0) return { ok: false, code: 'SIGNATURE_MISSING' };
  if (!/^\d{9,11}$/.test(input.timestamp)) return { ok: false, code: 'TIMESTAMP_INVALID' };
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(input.timestamp)) > TIMESTAMP_TOLERANCE_SEC) {
    return { ok: false, code: 'TIMESTAMP_OUT_OF_RANGE' };
  }
  let matched = false;
  for (const secret of input.secrets) {
    const expected = await computeSignature(secret, input.timestamp, input.rawBody);
    for (const candidate of provided) if (constantTimeEqual(expected, candidate)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, code: 'SIGNATURE_INVALID' };
}
