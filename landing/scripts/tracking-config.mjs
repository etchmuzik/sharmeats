import { createHash } from 'node:crypto';

export const project = 'ilqpsebcfbaoaogimhud';
export const endpoint = 'https://' + project + '.supabase.co';

// The existing static merchant site publishes this same public anon key.
// Accept only that exact value from the fallback, even after a site rebuild.
// Never execute remote JS or load any configuration from the recipient's browser.
const merchant = 'https://merchant.sharmeats.online';
const publicKeyHash = '8581edb3a109a71c99118064fc77a6621447e50b028d302e4072556ebcb3fee0';

async function read(path) {
  const response = await fetch(merchant + path, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error('Merchant browser config unavailable');
  return response.text();
}

async function merchantPublicKey() {
  const html = await read('/signup/');
  const scripts = html.matchAll(/<script\b[^>]*\bsrc="(\/_next\/static\/chunks\/[\w/()%-]+\.js)"/g);
  for (const [, path] of scripts) {
    const js = await read(path);
    if (!js.includes(endpoint)) continue;
    for (const [key] of js.matchAll(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g)) {
      if (createHash('sha256').update(key).digest('hex') === publicKeyHash) return key;
    }
  }
  throw new Error('Set NEXT_PUBLIC_SUPABASE_ANON_KEY for the production tracking export');
}

export function isPublicKey(key) {
  if (/^sb_publishable_[\w-]{20,}$/.test(key)) return true;
  if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return false;
  try {
    const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
    return claims.role === 'anon' && claims.ref === project && claims.exp > Date.now() / 1000;
  } catch {
    return false;
  }
}

export async function trackingConfig() {
  const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: configured } = process.env;
  // ci.yml supplies the same dummy pair to all web apps. Exercise the real
  // Hostinger configuration path in CI, without shipping those placeholders.
  const fixture = process.env.CI === 'true' && url === 'https://placeholder.supabase.co'
    && configured === 'placeholder-anon-key';
  if (!fixture && url !== undefined && url !== endpoint) {
    throw new Error('Expected the Sharm Eats production tracking endpoint');
  }
  const key = fixture || configured === undefined ? await merchantPublicKey() : configured;
  if (!isPublicKey(key)) throw new Error('Expected a Sharm Eats public browser key');
  return { NEXT_PUBLIC_SUPABASE_URL: endpoint, NEXT_PUBLIC_SUPABASE_ANON_KEY: key };
}
