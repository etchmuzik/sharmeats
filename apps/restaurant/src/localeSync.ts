import { getSupabase, isSupabaseConfigured } from './supabase';
import type { RestaurantLocale } from './i18n';

/**
 * Write `locale` to the signed-in staffer's row. Never throws.
 * Returns true when the write landed, so callers (and tests) can assert.
 */
export async function syncLocaleToProfile(
  locale: RestaurantLocale,
  profileId: string,
): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  try {
    const sb = getSupabase();
    const {
      data: { user },
    } = await sb.auth.getUser();
    if (!user || user.id !== profileId) return false;
    // A customer can authenticate here too. Only active kitchen staff should
    // inherit the shared tablet's preference; the RPC omits blocked/non-members.
    const { data: memberships, error: membershipError } = await sb
      .rpc('my_merchant_capabilities')
      .contains('capabilities', ['view_orders'])
      .limit(1);
    if (membershipError || !memberships?.length) return false;
    const { error } = await sb
      .from('users')
      .update({ locale })
      .eq('id', profileId);
    return !error;
  } catch {
    // Signed out, offline, or a transient failure. Deliberately silent.
    return false;
  }
}
