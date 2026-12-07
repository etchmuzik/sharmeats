/**
 * Signed requests from Menyo:
 *   order.status  a kitchen step taken on Menyo (accept / reject / preparing /
 *                 ready). Applied through menyo_advance_order_status, which
 *                 permits only the merchant transitions and binds the order to
 *                 the link's restaurant.
 *   link.updated  the venue paused, resumed, disconnected or changed toggles.
 *
 * Deployed with --no-verify-jwt: Menyo has no Supabase session. Every request
 * is authenticated by HMAC over "<timestamp>.<raw body>" with a 5-minute
 * window; the request id in the signed body is stored by the RPC, so a replay
 * inside the window is answered as a duplicate and changes nothing.
 */
import { fail, json, errorCode } from '../_shared/menyo/http.ts';
import { verifySignature } from '../_shared/menyo/signature.ts';
import { isLinkId, isUuid } from '../_shared/menyo/client.ts';

export const MAX_BODY_BYTES = 16 * 1024;
const KITCHEN_STEPS = new Set(['accepted', 'rejected', 'preparing', 'ready']);
const LINK_STATES = new Set(['active', 'paused', 'revoked']);

export interface InboundDeps {
  inboundSecrets: string[];
  enabled: () => Promise<boolean>;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
  nowSec?: number;
}

const STATUS_FOR_CODE: Record<string, number> = {
  ILLEGAL_TRANSITION: 409,
  CARD_NOT_PAID: 409,
  LINK_NOT_ACTIVE: 409,
  LINK_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  INTEGRATION_DISABLED: 503,
};

export async function handleMenyoInbound(req: Request, deps: InboundDeps): Promise<Response> {
  if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'POST only');
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return fail(413, 'PAYLOAD_TOO_LARGE', 'Body exceeds 16 KB');

  const signature = await verifySignature({
    secrets: deps.inboundSecrets,
    timestamp: req.headers.get('x-menyo-timestamp'),
    signature: req.headers.get('x-menyo-signature'),
    rawBody: raw,
    nowSec: deps.nowSec,
  });
  if (!signature.ok) {
    return signature.code === 'SIGNATURE_NOT_CONFIGURED'
      ? fail(503, signature.code, 'Inbound secret is not configured')
      : fail(401, signature.code, 'Signature verification failed');
  }
  if (!(await deps.enabled())) return fail(503, 'INTEGRATION_DISABLED', 'The Menyo integration is switched off');

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, 'INVALID_JSON', 'Body is not JSON');
  }
  if (!isUuid(body.requestId) || body.requestId !== req.headers.get('x-menyo-request-id')) {
    return fail(422, 'INVALID_REQUEST_ID', 'requestId must be a UUID matching x-menyo-request-id');
  }
  if (!isLinkId(body.linkId)) return fail(422, 'INVALID_LINK', 'linkId is malformed');

  if (body.type === 'order.status') {
    if (!isUuid(body.orderId)) return fail(422, 'INVALID_ORDER', 'orderId must be a UUID');
    if (typeof body.status !== 'string' || !KITCHEN_STEPS.has(body.status)) {
      return fail(422, 'INVALID_STATUS', 'status must be accepted, rejected, preparing or ready');
    }
    const note = typeof body.note === 'string' ? body.note.slice(0, 300) : null;
    const { data, error } = await deps.rpc('menyo_advance_order_status', {
      p_request_id: body.requestId,
      p_menyo_link_id: body.linkId,
      p_order_id: body.orderId,
      p_new_status: body.status,
      p_note: note,
    });
    if (error) {
      const code = errorCode(error.message);
      const status = STATUS_FOR_CODE[code] ?? 500;
      if (status === 500) console.error('[menyo-inbound] order.status failed', error.message);
      return fail(status, status === 500 ? 'INTERNAL' : code, status === 500 ? 'Could not apply the update' : error.message.slice(0, 200));
    }
    const result = (data as { result?: string; status?: string }) ?? {};
    return json({ ok: true, result: result.result ?? 'applied', status: result.status ?? body.status });
  }

  if (body.type === 'link.updated') {
    if (!isUuid(body.merchantId)) return fail(422, 'INVALID_MERCHANT', 'merchantId must be a UUID');
    if (typeof body.status !== 'string' || !LINK_STATES.has(body.status)) return fail(422, 'INVALID_STATUS', 'status is invalid');
    const { data, error } = await deps.rpc('menyo_link_apply_update', {
      p_menyo_link_id: body.linkId,
      p_restaurant_id: body.merchantId,
      p_status: body.status,
      p_orders_enabled: typeof body.ordersEnabled === 'boolean' ? body.ordersEnabled : null,
      p_menu_sharing_enabled: typeof body.menuSharingEnabled === 'boolean' ? body.menuSharingEnabled : null,
    });
    if (error) {
      console.error('[menyo-inbound] link.updated failed', error.message);
      return fail(500, 'INTERNAL', 'Could not apply the link update');
    }
    return data === true ? json({ ok: true, result: 'applied' }) : fail(404, 'LINK_NOT_FOUND', 'No such link for this merchant');
  }

  return fail(422, 'UNKNOWN_TYPE', 'Unsupported message type');
}
