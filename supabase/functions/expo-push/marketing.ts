import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { type AttemptOutcome, type AttemptSeed, settleAttempts } from './outbox.ts';

export const MARKETING_EVENTS = new Set(['campaign', 'cart_reminder', 'reorder_reminder']);

// RPCs are subject to PostgREST's response limit.
// Use a stable token-id cursor so an installation removed on page one doesn't
// cause the first installation on page two to be skipped.
export const TARGET_PAGE = 500;

export async function collectAudience<T extends { id: string }>(
  page: (after: string | null, size: number) => Promise<T[]>,
): Promise<T[]> {
  const audience: T[] = [];
  let after: string | null = null;
  while (true) {
    const rows: T[] = await page(after, TARGET_PAGE);
    if (!rows.length) return audience;
    for (const row of rows) {
      if (!row.id || (after && row.id <= after)) throw new Error('Invalid audience cursor');
      after = row.id;
      audience.push(row);
    }
    if (rows.length < TARGET_PAGE) return audience;
  }
}

/** Insert the whole audience in one transaction before the first Expo call.
 * Generating IDs here avoids a truncated insert().select() response. A failed
 * insert leaves the entire campaign recoverable, with no missing second page. */
export async function recordPromotionAttempts(admin: SupabaseClient, messageId: string, seeds: AttemptSeed[]) {
  if (!seeds.length) return [];
  const claimedAt = new Date().toISOString();
  const attempts = seeds.map(seed => ({ ...seed, attemptId: crypto.randomUUID() }));
  const { error } = await admin.from('push_attempts').insert(attempts.map(a => ({
    id: a.attemptId,
    message_id: messageId,
    push_token_id: a.tokenId,
    token_snapshot: a.token,
    recipient_user_id: a.userId,
    attempt_no: 1,
    status: 'processing',
    claimed_at: claimedAt,
  })));
  if (error) throw new Error('Promotion attempts unavailable');
  return attempts;
}

/** Persist this Expo response before sending another promotional batch. */
export async function settlePromotionChunk(
  admin: SupabaseClient,
  messageId: string,
  outcomes: AttemptOutcome[],
  logError: (message: string) => void = console.error,
): Promise<void> {
  const tracked = outcomes.filter(outcome => outcome.attemptId !== null);
  if (!tracked.length) return;
  try {
    const { error } = await admin.rpc('settle_promotion_attempts', {
      p_message_id: messageId,
      p_outcomes: tracked.map(outcome => ({
        attempt_id: outcome.attemptId,
        status: outcome.status,
        ticket_id: outcome.ticketId ?? null,
        error_code: outcome.errorCode ?? null,
        error_detail: outcome.errorDetail?.slice(0, 500) ?? null,
      })),
    });
    if (!error) return;
  } catch {
    // A dropped response can follow a committed transaction. Repeating the
    // idempotent database writes is safe. Never repeat the Expo request here.
  }
  logError('expo-push: falling back to individual promotion settlements');
  await settleAttempts(admin, messageId, tracked, logError);
}
