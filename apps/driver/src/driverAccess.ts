import type { User } from '@supabase/supabase-js';

type DriverIdentity = Pick<User, 'id' | 'app_metadata'>;

/** Only the authentication service can set app_metadata. Never use an email,
 * deep link, device preference or user-editable user_metadata to select a shift.
 * This selects local UI only. It grants no driver role or server permissions. */
export function isReviewAccount(user?: DriverIdentity | null): boolean {
  return Boolean(user?.id) && user?.app_metadata?.sharmeats_driver_demo === true;
}

export function liveDriverProfileId(user?: DriverIdentity | null): string | undefined {
  return isReviewAccount(user) ? undefined : user?.id;
}
