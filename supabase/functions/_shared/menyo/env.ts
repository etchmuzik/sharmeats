/**
 * Menyo integration configuration, read per request (rotation = secret change,
 * no redeploy). Secrets shorter than 32 characters are treated as unset, so a
 * typo can never become a weak key.
 *
 *   MENYO_BASE_URL              https://www.menyo.pro (pinned; the apex redirects and redirects are refused)
 *   MENYO_API_KEY               mny_live_… issued in Menyo admin → SharmEats
 *   MENYO_WEBHOOK_SECRET        signs the order events we send to Menyo
 *   MENYO_INBOUND_SECRET        verifies kitchen steps Menyo sends us
 *   MENYO_INBOUND_SECRET_PREVIOUS  optional, accepted during a rotation
 *   PUSH_INTERNAL_SECRET        existing DB → function secret (dispatch nudges)
 */
const MIN_SECRET = 32;

type Getter = (name: string) => string | undefined;

function secret(get: Getter, name: string): string | null {
  const value = get(name)?.trim();
  return value && value.length >= MIN_SECRET ? value : null;
}

export interface MenyoEnv {
  baseUrl: string | null;
  apiKey: string | null;
  webhookSecret: string | null;
  inboundSecrets: string[];
}

export function menyoEnv(get: Getter = (n) => Deno.env.get(n)): MenyoEnv {
  let baseUrl: string | null = null;
  try {
    const raw = get('MENYO_BASE_URL')?.trim() ?? '';
    const url = new URL(raw);
    if (url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      baseUrl = raw.replace(/\/+$/, '');
    }
  } catch {
    baseUrl = null;
  }
  const apiKey = get('MENYO_API_KEY')?.trim() ?? '';
  return {
    baseUrl,
    apiKey: apiKey.startsWith('mny_live_') && apiKey.length >= 40 ? apiKey : null,
    webhookSecret: secret(get, 'MENYO_WEBHOOK_SECRET'),
    inboundSecrets: [secret(get, 'MENYO_INBOUND_SECRET'), secret(get, 'MENYO_INBOUND_SECRET_PREVIOUS')].filter(
      (s): s is string => s !== null,
    ),
  };
}
