/**
 * Calls SharmEats makes to Menyo's partner API, with the Menyo-issued key.
 * The base URL comes from env only; redirects are refused so a compromised
 * DNS answer cannot bounce the key to another host.
 */
import type { MenyoEnv } from './env.ts';

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 6 * 1024 * 1024;

export type MenyoResult<T> =
  | { ok: true; status: number; data: T; etag: string | null }
  | { ok: false; status: number; code: string; message: string };

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class MenyoClient {
  constructor(private env: MenyoEnv, private fetchImpl: FetchLike = fetch) {}

  get configured(): boolean {
    return !!this.env.baseUrl && !!this.env.apiKey;
  }

  private async call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<MenyoResult<T>> {
    if (!this.configured) return { ok: false, status: 503, code: 'MENYO_NOT_CONFIGURED', message: 'Menyo connection is not configured' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.env.baseUrl}/api/partners/sharmeats/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.env.apiKey}`,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
        redirect: 'error',
      });
      const etag = res.headers.get('etag');
      if (res.status === 304) return { ok: true, status: 304, data: null as T, etag };
      const text = await res.text();
      if (text.length > MAX_BODY_BYTES) return { ok: false, status: 502, code: 'MENYO_RESPONSE_TOO_LARGE', message: 'Menyo response too large' };
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        return { ok: false, status: 502, code: 'MENYO_BAD_RESPONSE', message: 'Menyo returned invalid JSON' };
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          code: typeof json?.error?.code === 'string' ? json.error.code : `HTTP_${res.status}`,
          message: typeof json?.error?.message === 'string' ? json.error.message.slice(0, 300) : 'Menyo refused the request',
        };
      }
      return { ok: true, status: res.status, data: json as T, etag };
    } catch (err) {
      const timedOut = (err as Error)?.name === 'AbortError';
      return { ok: false, status: 504, code: timedOut ? 'MENYO_TIMEOUT' : 'MENYO_UNREACHABLE', message: timedOut ? 'Menyo did not answer in time' : 'Could not reach Menyo' };
    } finally {
      clearTimeout(timer);
    }
  }

  claim(code: string, merchantId: string, merchantName: string) {
    return this.call<MenyoLink>('POST', '/links/claim', { code, merchantId, merchantName });
  }
  getLink(linkId: string) {
    return this.call<MenyoLink>('GET', `/links/${encodeURIComponent(linkId)}`);
  }
  deleteLink(linkId: string) {
    return this.call<{ linkId: string; status: string }>('DELETE', `/links/${encodeURIComponent(linkId)}`);
  }
  getMenu(linkId: string, etag?: string | null) {
    return this.call<unknown>('GET', `/links/${encodeURIComponent(linkId)}/menu`, undefined, etag ? { 'if-none-match': etag } : {});
  }
}

export interface MenyoLink {
  linkId: string;
  merchantId: string;
  status: 'active' | 'paused' | 'revoked';
  capabilities: { orders: boolean; menu: boolean };
  place?: { name: string; currency: string; logoUrl: string | null };
}

export const isLinkId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{20,40}$/.test(v);
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
