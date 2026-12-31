import { randomUUID } from 'expo-crypto';
import { isBackendLive } from '.';
import { authRepoSupabase } from './supabase/auth';
import { getSupabase } from './supabase/client';
import type { CourierStatus } from '../courier/journey';

export { randomUUID as newCourierRequestId };

export interface CourierOptions {
  available: boolean;
  /** Open to everyone, and this visitor only has to sign in. */
  sign_in?: boolean;
  categories?: string[];
  refused?: string[];
  bands?: { code: string; max_weight_kg: number; max_value_egp: number }[];
  rider_free?: boolean;
  /** The exact words the booking is recorded against, by language. */
  terms?: Record<string, string[]>;
}

export interface CourierContact { name: string; phone: string; address: string; notes?: string | null }

export interface CourierJob {
  id: string;
  reference: string;
  status: CourierStatus;
  version: number;
  created_at: string;
  fee_egp: number;
  category: string;
  band: string;
  fragile: boolean;
  cash_paid: boolean;
  to_name: string | null;
  to_address: string | null;
  detail: null | {
    pickup: CourierContact;
    dropoff: CourierContact;
    description: string | null;
    pickup_code: string | null;
    delivery_code: string | null;
    return_code: string | null;
    rider: null | { name: string; phone: string; vehicle: string; plate: string; lat: number | null; lng: number | null };
  };
}

export interface CourierQuote { quote_id: string; price_egp: number; billable_distance_m: number; expires_at: string }

export interface CourierParcel {
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  category: string;
  band: string;
  valueEgp: number;
  fragile: boolean;
}

async function call(name: string, params: Record<string, unknown> = {}) {
  if (!isBackendLive) throw new Error('COURIER_UNAVAILABLE');
  await authRepoSupabase.ensureSession();
  const { data, error } = await getSupabase().rpc(name, params);
  if (error) throw error;
  return data;
}

export const courier = {
  /** Asked by the home screen, so it never creates an account and never throws:
   * an older server without courier simply doesn't offer it. */
  async options(): Promise<CourierOptions> {
    if (!isBackendLive) return { available: false };
    try {
      const { data, error } = await getSupabase().rpc('courier_options');
      return error || !data ? { available: false } : data as CourierOptions;
    } catch {
      return { available: false };
    }
  },
  async quote(parcel: CourierParcel): Promise<CourierQuote> {
    const rows = await call('quote_my_courier', {
      p_pickup_lat: parcel.pickup.lat, p_pickup_lng: parcel.pickup.lng,
      p_dropoff_lat: parcel.dropoff.lat, p_dropoff_lng: parcel.dropoff.lng,
      p_category: parcel.category, p_band: parcel.band, p_value_egp: parcel.valueEgp,
      p_fragile: parcel.fragile, p_request_id: randomUUID(),
    }) as CourierQuote[] | null;
    if (!rows?.[0]) throw new Error('COURIER_RESPONSE_MISSING');
    return rows[0];
  },
  async book(quoteId: string, pickup: CourierContact, dropoff: CourierContact, description: string, requestId: string) {
    return await call('book_my_courier', {
      p_quote_id: quoteId, p_pickup: pickup, p_dropoff: dropoff,
      p_description: description, p_accept_terms: true, p_request_id: requestId,
    }) as string;
  },
  async jobs() {
    return (await call('my_courier_jobs') ?? []) as CourierJob[];
  },
  async job(id: string) {
    return ((await call('my_courier_jobs', { p_job_id: id }) ?? []) as CourierJob[])[0] ?? null;
  },
  async cancel(job: CourierJob) {
    await call('cancel_delivery_job', {
      p_job_id: job.id, p_expected_version: job.version, p_reason: 'sender_cancelled',
      p_idempotency_key: `cancel:v${job.version}`,
    });
  },
};
