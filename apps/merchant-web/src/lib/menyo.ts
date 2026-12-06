/**
 * Pure helpers for the Menyo connection panel (menu page).
 * The edge function `menyo-merchant` is the authority; these only shape input
 * and output for people.
 */

/** Crockford base32, as Menyo generates it (no I, L, O, U). */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Live-format what someone types into "MENYO-XXXX-XXXX": uppercase, the
 * look-alike letters mapped the way Menyo maps them, dashes inserted.
 */
export function formatPairingInput(raw: string): string {
  let v = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (v.startsWith('MENYO')) v = v.slice(5);
  v = v.replace(/O/g, '0').replace(/[IL]/g, '1');
  v = [...v].filter((c) => CROCKFORD.includes(c)).join('').slice(0, 8);
  if (v.length === 0) return '';
  return v.length <= 4 ? `MENYO-${v}` : `MENYO-${v.slice(0, 4)}-${v.slice(4)}`;
}

export const isCompletePairingCode = (formatted: string) => /^MENYO-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(formatted);

export interface MenyoDiff {
  newSections: string[];
  added: { name: string; section: string; priceEgp: number }[];
  linked: { name: string; section: string }[];
  priceChanged: { name: string; from: number; to: number }[];
  renamed: { from: string; to: string }[];
  availability: { name: string; available: boolean }[];
  retired: { name: string }[];
  unchanged: number;
  total: number;
}

/** Number of item-level changes an apply would make. */
export function changeCount(diff: MenyoDiff): number {
  const touched = new Set<string>();
  for (const a of diff.added) touched.add(`+${a.name}`);
  for (const p of diff.priceChanged) touched.add(p.name);
  for (const r of diff.renamed) touched.add(r.to);
  for (const a of diff.availability) touched.add(a.name);
  for (const l of diff.linked) touched.add(l.name);
  return touched.size + diff.retired.length;
}

export type LinkState = 'live' | 'paused' | 'orders_off' | 'menu_off' | 'revoked' | 'none';

export function linkState(link: { status: string; orders_enabled: boolean; menu_sharing_enabled: boolean } | null): LinkState {
  if (!link) return 'none';
  if (link.status === 'revoked') return 'revoked';
  if (link.status === 'paused') return 'paused';
  if (!link.menu_sharing_enabled) return 'menu_off';
  if (!link.orders_enabled) return 'orders_off';
  return 'live';
}

/** Edge-function error envelope → one readable sentence. */
export function menyoErrorMessage(body: unknown, fallback: string): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === 'string' && message.length > 0 && message.length <= 300 ? message : fallback;
}
