/**
 * Proof of delivery: a photo captured at handoff.
 *
 * WHY IT IS NOT A HARD GATE: `advance_order_status` is untouched and never
 * refuses a delivery for missing proof (see mig 194). The button in the UI waits
 * for a photo where one is required, but the status transition does not wait for
 * the upload — a driver on bad mobile data must never be stranded on an order
 * they have physically completed. `recordProof` is therefore called AFTER the
 * status advance, and a failure to upload is reported without rolling the
 * delivery back. `ops_deliveries_missing_proof` is how the resulting gap is
 * policed.
 *
 * The bytes go to the private 'delivery-proof' bucket under a path the storage
 * policy pins to the caller's own uid; the row in `delivery_proofs` is the index
 * and is written by the `record_delivery_proof` RPC, which re-checks the path and
 * snapshots the order's dropoff preference server-side.
 */
import { getSupabase } from './supabase';
import { validateProofUpload } from './proofImage';
export { validateProofUpload } from './proofImage';

/**
 * Dropoff preferences where nobody is at the door, so a photo is the only
 * evidence the handoff happened.
 *
 * MUST stay in step with `public.delivery_proof_required(text)` in mig 194 —
 * the DB copy drives the ops report, this copy drives the button. A mismatch
 * would either nag drivers for photos ops never asks about, or quietly stop
 * requiring one that ops then flags as missing.
 */
export const PROOF_REQUIRED_PREFERENCES = ['leave_at_door', 'no_bell'] as const;

/** Fails closed on null/unknown: never demand a photo we cannot justify. */
export function isProofRequired(dropoffPreference: string | null | undefined): boolean {
  if (!dropoffPreference) return false;
  return (PROOF_REQUIRED_PREFERENCES as readonly string[]).includes(dropoffPreference);
}

/**
 * `<uid>/<order-uuid>-<epoch-ms>.<ext>`.
 *
 * Shape is load-bearing twice over: the storage INSERT policy matches this with
 * a regex, and `record_delivery_proof` reconstructs it to confirm the path
 * belongs to both the caller and the order. Changing it here without changing
 * mig 194 breaks uploads outright.
 */
export function buildProofPath(
  userId: string,
  orderId: string,
  ts: number,
  extension: string,
): string {
  if (!Number.isSafeInteger(ts) || ts <= 0) throw new Error('Invalid capture timestamp');
  return `${userId}/${orderId}-${ts}.${extension}`;
}

/** The upload and metadata RPC can lose their responses independently. One
 * capturedAt value and one immutable path survive every retry for this photo. */
export async function recordProof(
  orderId: string,
  uri: string,
  capturedAt: number,
  selectedMimeType?: string | null,
  selectedFileSize?: number | null,
  expectedProfileId?: string,
): Promise<string> {
  const client = getSupabase();
  const { data: { user }, error } = await client.auth.getUser();
  if (error) throw error;
  if (!user || (expectedProfileId && user.id !== expectedProfileId)) throw new Error('Driver session changed');

  async function confirm(path: string): Promise<string | null> {
    const { data, error: receiptError } = await client.rpc('confirm_uploaded_delivery_proof', {
      p_order_id: orderId, p_storage_path: path,
    });
    if (receiptError?.code === '23514' && receiptError.message === 'PROOF_UPLOAD_REQUIRED') return null;
    if (receiptError) throw receiptError;
    if (typeof data !== 'string') throw new Error('Photo receipt unavailable');
    return data;
  }

  // A prior attempt may have succeeded even if the device lost its response.
  const known = selectedMimeType && selectedFileSize ? validateProofUpload(selectedMimeType, selectedFileSize) : null;
  if (known) {
    const received = await confirm(buildProofPath(user.id, orderId, capturedAt, known.extension));
    if (received) return received;
  }
  const response = await fetch(uri);
  const blob = await response.blob();
  const { contentType, extension } = validateProofUpload(selectedMimeType ?? blob.type, blob.size);
  const path = buildProofPath(user.id, orderId, capturedAt, extension);
  if (!known) {
    const received = await confirm(path);
    if (received) return received;
  }
  const bucket = client.storage.from('delivery-proof');
  const { error: uploadError } = await bucket.upload(path, blob, { contentType, upsert: false });
  // An already-existing object or a lost upload acknowledgment is recoverable
  // by the same receipt RPC. Never remove bytes another attempt may have indexed.
  const received = await confirm(path);
  if (received) return received;
  throw uploadError ?? new Error('Photo upload was not confirmed');
}
