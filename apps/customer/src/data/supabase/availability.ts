import type { Restaurant, RestaurantAvailability } from '../types';
import { getSupabase } from './client';

function parseAvailability(raw: unknown): { id: string; availability: RestaurantAvailability } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const { restaurant_id: id, is_open: isOpen, reason, schedule_configured: scheduleConfigured } = r;
  if (typeof id !== 'string' || typeof isOpen !== 'boolean' || typeof scheduleConfigured !== 'boolean' ||
      (reason !== 'open' && reason !== 'paused' && reason !== 'manual_closed' && reason !== 'outside_hours') ||
      (reason === 'open') !== isOpen || r.timezone !== 'Africa/Cairo' || typeof r.evaluated_at !== 'string') return null;
  const evaluatedAt = Date.parse(r.evaluated_at);
  if (r.next_open_at !== null && typeof r.next_open_at !== 'string') return null;
  const nextOpenAt = r.next_open_at === null ? null : Date.parse(r.next_open_at);
  if (!Number.isFinite(evaluatedAt) || (nextOpenAt !== null && !Number.isFinite(nextOpenAt))) return null;
  return { id, availability: { isOpen, reason, evaluatedAt, nextOpenAt, scheduleConfigured } };
}

export async function availabilityForIds(restaurantIds: string[]): Promise<Map<string, RestaurantAvailability>> {
  const found = new Map<string, RestaurantAvailability>();
  const ids = [...new Set(restaurantIds)];
  // A single unavailable batch must not hide the catalog or mark other venues closed.
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100);
    try {
      const { data, error } = await getSupabase().rpc('get_restaurant_availability', {
        p_restaurant_ids: batch,
      });
      if (error || !Array.isArray(data)) continue;
      for (const raw of data) {
        const row = parseAvailability(raw);
        if (row && batch.includes(row.id)) found.set(row.id, row.availability);
      }
    } catch {
      // Display the restaurant and indicate that its hours could not be checked.
    }
  }
  return found;
}

export async function withAvailability(restaurants: Restaurant[]): Promise<Restaurant[]> {
  const found = await availabilityForIds(restaurants.map(r => r.id));
  return restaurants.map(r => ({ ...r, availability: found.get(r.id) ?? null }));
}

export async function availabilitySlots(id: string, times: number[]): Promise<RestaurantAvailability[]> {
  const requested = [...new Set(times)].sort((a, b) => a - b);
  if (!requested.length) return [];
  if (requested.length > 16 || requested.some(time => !Number.isFinite(time))) throw new Error('INVALID_AVAILABILITY_TIMES');
  const { data, error } = await getSupabase().rpc('get_restaurant_availability_slots', {
    p_restaurant_id: id, p_times: requested.map(time => new Date(time).toISOString()),
  });
  if (error) throw error;
  const result = new Map<number, RestaurantAvailability>();
  for (const raw of Array.isArray(data) ? data : []) {
    const row = parseAvailability(raw);
    if (row?.id === id && requested.includes(row.availability.evaluatedAt)) result.set(row.availability.evaluatedAt, row.availability);
  }
  return requested.flatMap(time => result.get(time) ?? []);
}
