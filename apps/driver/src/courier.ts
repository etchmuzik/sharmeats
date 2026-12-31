/** Parcel work ("Send a parcel"). The server owns every step, code and price;
 * a rider the team hasn't allowed for parcels simply gets an empty answer. */
import { getSupabase } from './supabase';

export interface CourierPlace { name: string; phone: string; address: string; notes: string | null; lat: number; lng: number }
export interface CourierOffer {
  id: string; expires_at: string; earn_egp: number; collect_egp: number;
  category: string; band: string; fragile: boolean; to_pickup_m: number | null; trip_m: number;
}
export interface CourierJob {
  id: string; reference: string; status: string; earn_egp: number; collect_egp: number;
  category: string; band: string; fragile: boolean; description: string | null;
  pickup: CourierPlace; dropoff: CourierPlace;
}
/** `allowed`: the team lets this rider carry parcels, or a parcel is in hand. */
export interface CourierWork { allowed: boolean; offers: CourierOffer[]; job: CourierJob | null; week: { count: number; earned_egp: number } }
export type CourierStep = 'arrived' | 'collect' | 'deliver' | 'cannot_collect' | 'cannot_deliver' | 'returned';
export type CourierAnswer = { ok: true } | { ok: false; error: 'WRONG_CODE' | 'CODE_LOCKED'; attempts_left?: number };

/** null: this server has no courier service, so there is nothing to ask again. */
export async function getCourierWork(): Promise<CourierWork | null> {
  const { data, error } = await getSupabase().rpc('my_courier_work');
  if (error?.code === 'PGRST202') return null;
  if (error) throw error;
  return (data as CourierWork | null) ?? { allowed: false, offers: [], job: null, week: { count: 0, earned_egp: 0 } };
}

export async function respondToCourierOffer(id: string, accept: boolean): Promise<void> {
  const { error } = await getSupabase().rpc('respond_courier_offer', { p_offer_id: id, p_accept: accept });
  if (error) throw error;
}

export async function courierStep(
  job: CourierJob, step: CourierStep, extra: { code?: string; reason?: string } = {},
): Promise<CourierAnswer> {
  const { data, error } = await getSupabase().rpc('courier_rider_step', {
    p_job_id: job.id, p_step: step, p_code: extra.code ?? null,
    p_cash_egp: step === 'collect' ? job.collect_egp : null, p_reason: extra.reason ?? null,
  });
  if (error) throw error;
  return data as CourierAnswer;
}

export interface CourierStage {
  /** Which end of the trip the rider is heading to or standing at. */
  place: 'pickup' | 'dropoff';
  title: 'goPickup' | 'atPickup' | 'goDropoff' | 'bringBack';
  step: CourierStep;
  needsCode: boolean;
  cannot?: 'cannot_collect' | 'cannot_deliver';
}

/** null: nothing for the rider to press, because the team has the parcel. */
export function courierStage(status: string): CourierStage | null {
  switch (status) {
    case 'accepted': return { place: 'pickup', title: 'goPickup', step: 'arrived', needsCode: false, cannot: 'cannot_collect' };
    case 'arrived_pickup': return { place: 'pickup', title: 'atPickup', step: 'collect', needsCode: true, cannot: 'cannot_collect' };
    case 'out_for_delivery': return { place: 'dropoff', title: 'goDropoff', step: 'deliver', needsCode: true, cannot: 'cannot_deliver' };
    case 'returning': return { place: 'pickup', title: 'bringBack', step: 'returned', needsCode: true };
    default: return null;
  }
}

/** Four digits from any keyboard, or null while it is incomplete. */
export function courierCode(text: string): string | null {
  const digits = text.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/\s/g, '');
  return /^[0-9]{4}$/.test(digits) ? digits : null;
}

export function liveOffers(offers: CourierOffer[], now: number): CourierOffer[] {
  return offers.filter(offer => Date.parse(offer.expires_at) > now);
}
