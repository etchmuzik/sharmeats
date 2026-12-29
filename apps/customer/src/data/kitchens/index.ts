import { randomUUID } from 'expo-crypto';
import { isBackendLive } from '..';
import { authRepoSupabase } from '../supabase/auth';
import { getSupabase } from '../supabase/client';
import type { BookingAction, ChefRequest, KitchenApplication, KitchenBooking, KitchenProvider, MealBatch, MealRequest, NewBatch, ProviderBooking } from './types';

export * from './types';
export * from './time';
export { randomUUID as newKitchenRequestId };

interface KitchenCatalog { providers: KitchenProvider[]; batches: MealBatch[] }
interface KitchenWorkspace { provider: KitchenProvider | null; batches: MealBatch[]; bookings: ProviderBooking[] }

async function call<T>(name: string, params: Record<string, unknown> = {}, expectedOwner?: string): Promise<T> {
  if (!isBackendLive) throw new Error('KITCHENS_BACKEND_UNAVAILABLE');
  const { userId } = await authRepoSupabase.ensureSession();
  if (expectedOwner && expectedOwner !== userId) throw new Error('KITCHEN_ACCOUNT_CHANGED');
  const { data, error } = await getSupabase().rpc(name, params);
  if (error) throw error;
  if (data == null) throw new Error('KITCHENS_RESPONSE_MISSING');
  return data as T;
}

export const kitchens = {
  catalog: () => call<KitchenCatalog>('kitchen_catalog'),
  workspace: () => call<KitchenWorkspace & { access_blocked?: boolean }>('kitchen_workspace'),
  myBookings: (owner?: string) => call<KitchenBooking[]>('kitchen_my_bookings', {}, owner),
  apply: (data: KitchenApplication) => call<string>('kitchen_apply', { p_data: data }),
  publishBatch: (data: NewBatch) => call<string>('kitchen_publish_batch', { p_data: data }),
  closeBatch: (id: string) => call<string>('kitchen_close_batch', { p_id: id }),
  requestMeal: (data: MealRequest, owner?: string) => call<string>('kitchen_request_meal', { p_data: data }, owner),
  chefAvailability: (providerId: string, starts: string[], hours: number) =>
    call<boolean[]>('kitchen_chef_availability', { p_provider_id: providerId, p_starts: starts, p_hours: hours }),
  requestChef: (data: ChefRequest, owner?: string) => call<string>('kitchen_request_chef', { p_data: data }, owner),
  act: (id: string, action: BookingAction, totalEgp?: number, quoteDetails?: string) =>
    call<string>('kitchen_booking_action', {
      p_id: id, p_action: action, p_total_egp: totalEgp ?? null, p_quote_details: quoteDetails ?? null,
    }),
};

// Wall-clock minutes in Cairo. Sunday is index 0 and 1440 is midnight at day end.
export interface ChefWindow { start: number; end: number }
export interface ChefHours {
  revision: number;
  weekly: ChefWindow[][];
  overrides: { date: string; windows: ChefWindow[] }[];
}

export const chefHoursApi = {
  read: () => call<ChefHours>('kitchen_chef_hours'),
  save: ({ weekly, overrides, revision }: ChefHours) => call<ChefHours>('kitchen_save_chef_hours', {
    p_weekly: weekly, p_overrides: overrides, p_revision: revision,
  }),
};
