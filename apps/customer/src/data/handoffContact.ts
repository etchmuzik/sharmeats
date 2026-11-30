import { getSupabase } from './supabase/client';

export type ContactAnswer = 'available' | 'need_help';
type ContactStatus = 'awaiting_response' | 'contact_available' | 'escalated' | 'resolved';
export type HandoffContact = {
  id: string;
  order_id: string;
  kind: 'customer_unreachable' | 'restaurant_closed';
  status: ContactStatus;
  response: ContactAnswer | null;
  deadline_at: string;
  actions: ContactAnswer[];
};

function isAnswer(value: unknown): value is ContactAnswer {
  return value === 'available' || value === 'need_help';
}

export function readHandoffContact(raw: unknown, orderId: string): HandoffContact | null {
  if (raw == null) return null;
  if (typeof raw !== 'object') throw new Error('INVALID_HANDOFF_ISSUE');
  const r = raw as Record<string, unknown>;
  if (r.order_id !== orderId) throw new Error('INVALID_HANDOFF_ORDER');
  if (r.kind !== 'customer_unreachable' && r.kind !== 'restaurant_closed') return null;
  const status = r.status;
  if (
    typeof r.id !== 'string' || !r.id || typeof r.deadline_at !== 'string' ||
    !Number.isFinite(Date.parse(r.deadline_at)) ||
    !Array.isArray(r.actions) || (r.response !== null && !isAnswer(r.response)) ||
    (status !== 'awaiting_response' && status !== 'contact_available' && status !== 'escalated' &&
      status !== 'resolved')
  ) {
    throw new Error('INVALID_HANDOFF_ISSUE');
  }
  if (r.kind === 'restaurant_closed' && status === 'resolved') return null;
  const customerCanAnswer = r.kind === 'customer_unreachable' && status !== 'resolved';
  return {
    id: r.id,
    order_id: orderId,
    kind: r.kind,
    status,
    deadline_at: r.deadline_at,
    response: r.kind === 'customer_unreachable' ? r.response : null,
    actions: customerCanAnswer ? [...new Set(r.actions.filter(isAnswer))] : [],
  };
}

export async function getHandoffContact(orderId: string): Promise<HandoffContact | null> {
  if (process.env.EXPO_PUBLIC_USE_SUPABASE !== 'true') return null;
  const { data, error } = await getSupabase().rpc('get_order_handoff_issue', { p_order_id: orderId });
  if (error) throw error;
  return readHandoffContact(data, orderId);
}

async function sendHandoffResponse(issueId: string, action: ContactAnswer) {
  const { error } = await getSupabase().rpc('respond_order_handoff_issue', {
    p_issue_id: issueId,
    p_action: action,
  });
  if (error) throw error;
}

/** A response may have committed before the mobile network dropped. Read
 * the same issue again on either outcome without issuing a second write. */
export async function confirmHandoffResponse(
  issue: HandoffContact,
  action: ContactAnswer,
  send = sendHandoffResponse,
  read = getHandoffContact,
): Promise<{ current: HandoffContact | null; confirmed: boolean }> {
  if (!issue.actions.includes(action)) throw new Error('HANDOFF_ACTION_UNAVAILABLE');
  try {
    await send(issue.id, action);
  } catch { /* A fresh authorized read resolves an ambiguous write. */ }
  const current = await read(issue.order_id);
  return { current, confirmed: current?.id === issue.id && current.response === action };
}
