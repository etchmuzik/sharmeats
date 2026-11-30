/**
 * Live server-cart adapter (migs 168/169).
 *
 * READ is a plain table SELECT, not an RPC: customer_carts grants SELECT and RLS
 * scopes it to the caller, so a restore costs one cheap round trip with no
 * function call. WRITES go through the RPCs because the client holds no write
 * grant at all — see mig 169's header for why (the client must not be able to
 * choose its own `version`).
 */
import { getSupabase } from './client';
import { ALLERGY_KEYS, type AllergyKey, type ServerCart, type ServerCartLine, type ServerCartWrite } from '../types';

/** Raw row shape from customer_carts. */
interface CartRow {
  restaurant_id: string | null;
  items: unknown;
  kitchen_notes: string | null;
  aggregate_allergens?: unknown;
  version: number | string;
  updated_at: string;
  expires_at: string;
}

/**
 * The server stores snake_case identity lines. Parse defensively: this is the one
 * place a malformed or partially-migrated row could reach the cart store, and a
 * throw here would strand the customer on a blank cart with no way to recover.
 * Unparseable lines are dropped, not guessed at — a dropped line reappears as a
 * "removed" issue from prepare_cart, which is an outcome the UI already explains.
 */
function parseLines(raw: unknown): ServerCartLine[] {
  if (!Array.isArray(raw)) return [];
  const out: ServerCartLine[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const itemId = typeof e.item_id === 'string' ? e.item_id : null;
    const quantity = typeof e.quantity === 'number' ? e.quantity : Number(e.quantity);
    if (!itemId || !Number.isFinite(quantity) || quantity < 1) continue;
    const ids = Array.isArray(e.modifier_option_ids)
      ? e.modifier_option_ids.filter((v): v is string => typeof v === 'string')
      : [];
    const counts = e.modifier_quantities;
    const quantities = counts && typeof counts === 'object' && !Array.isArray(counts)
      ? Object.fromEntries(Object.entries(counts).filter(([id, n]) => ids.includes(id) && Number.isSafeInteger(n) && n > 1))
      : {};
    out.push({
      itemId,
      quantity: Math.floor(quantity),
      modifierOptionIds: ids,
      ...(Object.keys(quantities).length ? { modifierQuantities: quantities } : {}),
      // `?? undefined` so a SQL NULL does not become the literal string "null"
      // if this ever reaches a template.
      notes: typeof e.notes === 'string' && e.notes.length > 0 ? e.notes : undefined,
    });
  }
  return out;
}

/**
 * Does this error mean "another device wrote first"?
 *
 * PostgREST surfaces a raised exception across several fields depending on
 * client version and wrapping, so check all of them rather than betting on one
 * shape (same approach as isVerticalDenial in lib/prepareCart.ts).
 */
function isVersionConflict(e: unknown): boolean {
  if (e == null) return false;
  if (typeof e === 'string') return e.includes('CART_VERSION_CONFLICT');
  const err = e as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
  return [err.message, err.code, err.details, err.hint]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .includes('CART_VERSION_CONFLICT');
}

export const cartRepoSupabase = {
  async get(): Promise<ServerCart | null> {
    // maybeSingle(): "no cart yet" is the normal first-run state, not an error.
    const { data, error } = await getSupabase()
      .from('customer_carts')
      // The owner-only row has a small fixed shape. A legacy database omits
      // aggregate_allergens, which requires a review after cross-device restore.
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = data as CartRow;
    return {
      restaurantId: row.restaurant_id,
      lines: parseLines(row.items),
      kitchenNotes: row.kitchen_notes ?? undefined,
      aggregateAllergens: Array.isArray(row.aggregate_allergens)
        && row.aggregate_allergens.every(key => ALLERGY_KEYS.includes(key))
        ? [...new Set<AllergyKey>(row.aggregate_allergens)] : undefined,
      // version is bigint; PostgREST may deliver it as a string. Number() is safe
      // here — a cart would need ~9e15 edits to lose precision.
      version: Number(row.version),
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    };
  },

  async upsert(input: {
    restaurantId: string | null;
    lines: ServerCartLine[];
    kitchenNotes?: string;
    aggregateAllergens?: AllergyKey[];
    isCurrent?: () => boolean;
    expectedVersion: number;
  }): Promise<ServerCartWrite> {
    try {
      const client = getSupabase();
      const { data: auth, error: authError } = await client.auth.getSession();
      if (authError) throw authError;
      if (!auth.session || (input.isCurrent && !input.isCurrent())) throw new Error('CART_CHANGED');
      // Both supported writers must receive the same owner's credential if the
      // app switches accounts between the schema-cache reply and fallback.
      const authorization = 'Bearer ' + auth.session.access_token;
      const args = {
        p_restaurant_id: input.restaurantId,
        p_items: input.lines.map((l) => ({
          item_id: l.itemId,
          quantity: l.quantity,
          modifier_option_ids: l.modifierOptionIds,
          ...(l.modifierQuantities ? { modifier_quantities: l.modifierQuantities } : {}),
          notes: l.notes ?? null,
        })),
        p_kitchen_notes: input.kitchenNotes ?? null,
        p_expected_version: input.expectedVersion,
      };
      let result = await client.rpc('upsert_my_cart_with_allergens', {
        ...args, p_aggregate_allergens: input.aggregateAllergens ?? null,
      }).setHeader('Authorization', authorization);
      if (result.error?.code === 'PGRST202' && result.error.message.includes('upsert_my_cart_with_allergens')) {
        if (input.isCurrent && !input.isCurrent()) throw new Error('CART_CHANGED');
        result = await client.rpc('upsert_my_cart', args).setHeader('Authorization', authorization);
      }
      const { data, error } = result;
      if (error) throw error;
      // RETURNS TABLE, so PostgREST delivers an array of one row.
      const row = (Array.isArray(data) ? data[0] : data) as
        | { version: number | string; updated_at: string; expires_at: string }
        | undefined;
      if (!row) throw new Error('upsert_my_cart returned no row');
      return {
        ok: true,
        version: Number(row.version),
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      };
    } catch (e) {
      // A conflict is an expected outcome with a UI response, not a failure to
      // report. Everything else propagates.
      if (isVersionConflict(e)) return { ok: false, conflict: true };
      throw e;
    }
  },

  async clear(): Promise<void> {
    const { error } = await getSupabase().rpc('clear_my_cart');
    if (error) throw error;
  },
};
