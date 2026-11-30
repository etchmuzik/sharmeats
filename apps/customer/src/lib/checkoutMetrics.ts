import { track } from './analytics';
import { customizationFailureReason } from './customerError';

/** One mounted checkout intent. Retrying a failed request keeps its anonymous
 * measurement ID, separate from the idempotency key sent to the order RPC. */
export function createCheckoutMetrics(makeId: () => string) {
  let attemptId: string | undefined;
  const reported = new Set<string>();
  return {
    begin() {
      if (!attemptId) {
        attemptId = makeId();
        track('checkout_attempted', { attempt_id: attemptId });
      }
      return attemptId;
    },
    rejected(error: unknown) {
      const reason = customizationFailureReason(error);
      if (!attemptId || !reason || reported.has(reason)) return;
      reported.add(reason);
      track('customization_failed', { attempt_id: attemptId, reason });
    },
  };
}
