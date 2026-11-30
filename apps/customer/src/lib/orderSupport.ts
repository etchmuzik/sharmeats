import AsyncStorage from '@react-native-async-storage/async-storage';
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import type { OrderMessage } from '../data/types';

export const orderSupportReasons = [
  'order_late', 'order_missing_items', 'order_wrong', 'food_quality',
  'food_safety', 'payment', 'refund', 'driver', 'other',
] as const;
export type OrderSupportReason = (typeof orderSupportReasons)[number];

export function isOrderSupportReason(value: unknown): value is OrderSupportReason {
  return orderSupportReasons.some((reason) => reason === value);
}

export type OrderSupportCase = { id: string; orderId: string; orderCode: string; reason: OrderSupportReason | null; status: string; lastUpdate: number; unread: number };

export type OrderReport = {
  orderId: string;
  reason: OrderSupportReason;
  body: string;
  caseId?: string;
};
export type ReportReceipt = { caseId: string; message: OrderMessage };

const inFlight = new Map<string, Promise<ReportReceipt>>();

// Store only a digest and a random retry key. A lost response or a relaunch
// can replay the same report without storing the customer's details locally.
export async function submitOrderReport(
  userId: string | null, report: OrderReport,
  post: (input: OrderReport, requestId: string) => Promise<ReportReceipt>,
): Promise<ReportReceipt> {
  if (!userId) throw new Error('AUTH_REQUIRED');
  const fingerprint = await digestStringAsync(CryptoDigestAlgorithm.SHA256,
    JSON.stringify([userId, report.orderId, report.reason, report.caseId ?? null, report.body]));
  const key = 'support-report:' + fingerprint;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const submission = (async () => {
    const previous = await AsyncStorage.getItem(key);
    const requestId = previous ?? randomUUID();
    if (!previous) await AsyncStorage.setItem(key, requestId);
    const receipt = await post(report, requestId);
    // A stale key is safe to replay when storage cleanup fails.
    await AsyncStorage.removeItem(key).catch(() => undefined);
    return receipt;
  })();
  inFlight.set(key, submission);
  try { return await submission; } finally { inFlight.delete(key); }
}
