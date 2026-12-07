export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

export function fail(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return json({ ok: false, error: { code, message } }, status, headers);
}

/** Postgres raises 'CODE: detail' / 'CODE'; pull the code back out. */
export function errorCode(message: string | null | undefined): string {
  const match = /^([A-Z][A-Z0-9_]{2,})(?::|$)/.exec(message ?? '');
  return match ? match[1] : 'INTERNAL';
}
