import AsyncStorage from '@react-native-async-storage/async-storage';
import { getSupabase } from './supabase';
import type { OrderStatus } from './jobs';

export type HandoffKind = 'restaurant_closed' | 'customer_unreachable';
export type DriverResponse = 'contact_restored' | 'still_blocked';
export type HandoffIssue = {
  id: string;
  order_id: string;
  kind: HandoffKind;
  status: 'awaiting_response' | 'contact_available' | 'escalated' | 'resolved';
  deadline_at: string;
  response: 'available' | 'need_help' | null;
  actions: string[];
};

export function reportKind(status: OrderStatus): HandoffKind | null {
  if (['accepted', 'preparing', 'ready'].includes(status)) return 'restaurant_closed';
  if (status === 'out_for_delivery') return 'customer_unreachable';
  return null;
}

export function readIssue(raw: unknown, orderId: string): HandoffIssue | null {
  if (raw === null) return null;
  if (typeof raw !== 'object' || !raw) throw new Error('Invalid handoff response');
  const row = raw as Partial<HandoffIssue>;
  if (row.order_id !== orderId || typeof row.id !== 'string' ||
      !['restaurant_closed', 'customer_unreachable'].includes(row.kind ?? '') ||
      !['awaiting_response', 'contact_available', 'escalated', 'resolved'].includes(row.status ?? '') ||
      !Array.isArray(row.actions) || !row.actions.every(action => typeof action === 'string') ||
      typeof row.deadline_at !== 'string' || !Number.isFinite(Date.parse(row.deadline_at)) ||
      ![null, 'available', 'need_help'].includes(row.response ?? null)) throw new Error('Invalid handoff response');
  return row as HandoffIssue;
}

export async function getHandoffIssue(orderId: string) {
  const { data, error } = await getSupabase().rpc('get_order_handoff_issue', { p_order_id: orderId });
  if (error) throw error;
  return readIssue(data, orderId);
}

function requestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  // A request deduplication token. Authentication and assignment are checked by the RPC.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 3) | 8).toString(16);
  });
}

const inFlight = new Map<string, Promise<HandoffIssue>>();
export function reportHandoffIssue(profileId: string, orderId: string, kind: HandoffKind, previousIssueId: string | null): Promise<HandoffIssue> {
  const key = ['sharmeats.driver.handoff', profileId, orderId, kind].join('/');
  const pending = inFlight.get(key);
  if (pending) return pending;
  const operation = sendReport(key, orderId, kind, previousIssueId).finally(() => inFlight.delete(key));
  inFlight.set(key, operation);
  return operation;
}

async function sendReport(key: string, orderId: string, kind: HandoffKind, previousIssueId: string | null) {
  // After a lost response a read may already show a reported and resolved issue.
  // A later, genuine incident must never reuse that earlier report's token.
  const stored = await AsyncStorage.getItem(key);
  const previous = stored ? JSON.parse(stored) as { id: string; previousIssueId: string | null } : null;
  const id = previous && previous.previousIssueId === previousIssueId ? previous.id : requestId();
  if (id !== previous?.id) await AsyncStorage.setItem(key, JSON.stringify({ id, previousIssueId }));
  const { data, error } = await getSupabase().rpc('report_order_handoff_issue', {
    p_order_id: orderId, p_kind: kind, p_request_id: id,
  });
  if (error) throw error;
  const issue = readIssue(data, orderId);
  if (!issue) throw new Error('Handoff report was not confirmed');
  await AsyncStorage.removeItem(key);
  return issue;
}

export async function respondToHandoffIssue(issue: HandoffIssue, action: DriverResponse) {
  if (!issue.actions.includes(action)) throw new Error('Action is unavailable');
  const { data, error } = await getSupabase().rpc('respond_order_handoff_issue', {
    p_issue_id: issue.id, p_action: action,
  });
  if (error) throw error;
  const updated = readIssue(data, issue.order_id);
  if (!updated || updated.id !== issue.id) throw new Error('Handoff update was not confirmed');
  return updated;
}
