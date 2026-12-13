import { getSupabase } from './supabase/client';
import { inviteCode, type MealRequest } from '../lib/groupMeals';
import { newCheckoutId } from '../lib/checkoutId';

export type MealGroup = {
  invite: string;
  restaurant: string;
  host: boolean;
  revision: number;
  expires: string;
  requests: MealRequest[][];
};

type Operation =
  | { p_action: 'mine' }
  | { p_action: 'create'; p_restaurant: string }
  | { p_action: 'open' | 'withdraw' | 'close'; p_invite: string }
  | { p_action: 'send'; p_invite: string; p_choices: MealRequest[] }
  | { p_action: 'collect'; p_invite: string; p_revision: number; p_attempt: string };

export async function readGroup(op: Operation, owner: string): Promise<MealGroup | null> {
  const sb = getSupabase();
  const { data: { session } } = await sb.auth.getSession();
  if (session?.user.id !== owner) throw new Error('GROUP_UNAVAILABLE');
  const { data, error } = await sb.rpc('meal_group', op);
  if (error) throw new Error(error.message);
  if (op.p_action === 'collect') {
    if (data?.collected !== true) throw new Error('GROUP_UNAVAILABLE');
    return null;
  }
  if (op.p_action === 'close' || op.p_action === 'withdraw' || (!data && op.p_action === 'mine')) return null;
  if (!data || typeof data.invite !== 'string' || !inviteCode(data.invite) || typeof data.restaurant !== 'string' ||
      !inviteCode(data.restaurant) || !Array.isArray(data.requests) || !Number.isSafeInteger(data.revision) ||
      typeof data.host !== 'boolean' || !(Date.parse(data.expires) > 0) ||
      ('p_invite' in op && op.p_invite !== data.invite)) throw new Error('GROUP_UNAVAILABLE');
  return data;
}

// Retrying a lost response must use exactly the same token. Never auto-submit an order.
export async function collectGroup(group: MealGroup, owner: string, attempt = newCheckoutId()) {
  if (!group.host || !group.requests.length) throw new Error('GROUP_UNAVAILABLE');
  const op: Operation = { p_action: 'collect', p_invite: group.invite, p_revision: group.revision, p_attempt: attempt };
  try {
    await readGroup(op, owner);
  } catch (e) {
    if (e instanceof Error && /GROUP_|INVALID_SELECTION/.test(e.message)) throw e;
    await readGroup(op, owner);
  }
}
