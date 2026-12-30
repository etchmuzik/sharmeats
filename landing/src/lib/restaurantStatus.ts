import type { SupabaseClient } from '@supabase/supabase-js';

// A positive result means every visible food restaurant is closed. An open
// restaurant alone says nothing about dishes, drivers or the visitor's address.
export async function allRestaurantsClosed(client: SupabaseClient, signal: AbortSignal): Promise<boolean> {
  // One bounded read and at most one hours check. The RPC accepts up to 100
  // IDs. A larger catalog, a truncated response or a failure stays neutral.
  const { data, count, error } = await client.from('restaurants')
    .select('id', { count: 'exact' }).eq('vertical_id', 'food').eq('is_active', true)
    .limit(100).abortSignal(signal);
  if (error || !Array.isArray(data) || count !== data.length || count > 100) return false;
  // An empty anonymous read can also mean the catalog isn't visible.
  if (count === 0) return false;

  const ids = new Set(data.map(row => row?.id));
  if (ids.size !== count || [...ids].some(id => typeof id !== 'string' || !id.trim())) return false;
  const hours = await client.rpc('get_restaurant_availability', { p_restaurant_ids: [...ids] }, { get: true })
    .abortSignal(signal);
  if (hours.error || !Array.isArray(hours.data) || hours.data.length !== count) return false;
  return hours.data.every(row => row?.is_open === false &&
    ['manual_closed', 'paused', 'outside_hours'].includes(row.reason) && ids.delete(row.restaurant_id));
}
