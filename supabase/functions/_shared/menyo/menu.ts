/**
 * Menyo menu → SharmEats catalog, as pure functions.
 *
 *   parseMenyoMenu   validate the Menyo payload (contract §4) before trusting
 *                    any of it; size caps match Menyo's export ceiling.
 *   convertMenu      EGP + English + SharmEats catalog rules. Everything that
 *                    cannot be represented honestly is skipped with a warning,
 *                    never silently altered: free items, out-of-range prices,
 *                    option deltas past SharmEats' ±2000 EGP bound.
 *   diffMenu         what an apply would change, for the review sheet. Uses
 *                    the same matching rules as apply_menyo_menu_sync (link id,
 *                    then an unlinked row with the same name in the same place).
 *
 * apply_menyo_menu_sync re-validates everything: this module shapes the data,
 * the database is the authority.
 */

export const MAX_ITEMS = 2000;
const MAX_SECTIONS = 300;
const MAX_GROUPS = 30;
const MAX_OPTIONS = 60;
const PRICE_MIN = 1;
const PRICE_MAX = 10_000;
const DELTA_BOUND = 2_000;
const REF = /^[A-Za-z0-9_-]{1,64}$/;

// ─────────────────────────── Menyo payload ───────────────────────────

export interface MenyoOption { id: string; name: string; priceMinor: number; isAvailable: boolean; isDefault: boolean; order: number }
export interface MenyoModifier {
  id: string; name: string; type: 'SINGLE_CHOICE' | 'MULTI_CHOICE'; required: boolean; min: number; max: number | null; order: number;
  options: MenyoOption[];
}
export interface MenyoItem {
  id: string; name: string; description: string | null; priceMinor: number; imageUrl: string | null;
  isSoldOut: boolean; isVegan: boolean; spicyLevel: number; order: number;
  translations: Record<string, { name?: string; description?: string | null }>;
  modifiers: MenyoModifier[];
}
export interface MenyoCategory { id: string; name: string; order: number; translations: Record<string, { name?: string }>; items: MenyoItem[] }
export interface MenyoMenu {
  schemaVersion: number;
  place: { name: string; currency: string };
  menus: { id: string; name: string; categories: MenyoCategory[] }[];
}

type Check = { ok: true } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
const isInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1_000_000_000;

export function parseMenyoMenu(input: unknown): { ok: true; menu: MenyoMenu } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!isObj(input)) return fail('menu is not an object');
  if (input.schemaVersion !== 1) return fail(`unsupported schemaVersion ${String(input.schemaVersion)}`);
  if (!isObj(input.place) || !isStr(input.place.name, 300) || !/^[A-Z]{3}$/.test(String(input.place.currency))) {
    return fail('place is malformed');
  }
  if (!Array.isArray(input.menus) || input.menus.length > 20) return fail('menus must be an array of at most 20');
  let items = 0;
  let categories = 0;
  for (const [mi, menu] of input.menus.entries()) {
    if (!isObj(menu) || !Array.isArray(menu.categories)) return fail(`menus[${mi}] is malformed`);
    for (const [ci, cat] of menu.categories.entries()) {
      const at = `menus[${mi}].categories[${ci}]`;
      categories += 1;
      if (categories > MAX_SECTIONS) return fail(`more than ${MAX_SECTIONS} categories`);
      const c = checkCategory(cat, at);
      if (!c.ok) return c;
      items += (cat as { items: unknown[] }).items.length;
      if (items > MAX_ITEMS) return fail(`more than ${MAX_ITEMS} items`);
    }
  }
  return { ok: true, menu: input as unknown as MenyoMenu };
}

function checkCategory(cat: unknown, at: string): Check {
  if (!isObj(cat) || !isStr(cat.id, 64) || !REF.test(String(cat.id)) || !isStr(cat.name, 500) || !isInt(cat.order)) {
    return { ok: false, error: `${at} is malformed` };
  }
  if (cat.translations !== undefined && !isObj(cat.translations)) return { ok: false, error: `${at}.translations is malformed` };
  if (!Array.isArray(cat.items)) return { ok: false, error: `${at}.items is malformed` };
  for (const [ii, item] of cat.items.entries()) {
    const c = checkItem(item, `${at}.items[${ii}]`);
    if (!c.ok) return c;
  }
  return { ok: true };
}

function checkItem(item: unknown, at: string): Check {
  if (
    !isObj(item) || !isStr(item.id, 64) || !REF.test(String(item.id)) || !isStr(item.name, 500) ||
    !(item.description === null || isStr(item.description, 5000)) || !isInt(item.priceMinor) ||
    !(item.imageUrl === null || isStr(item.imageUrl, 4096)) || typeof item.isSoldOut !== 'boolean' ||
    typeof item.isVegan !== 'boolean' || !isInt(item.spicyLevel) || !isInt(item.order) || !Array.isArray(item.modifiers)
  ) {
    return { ok: false, error: `${at} is malformed` };
  }
  if (item.translations !== undefined && !isObj(item.translations)) return { ok: false, error: `${at}.translations is malformed` };
  if (item.modifiers.length > 100) return { ok: false, error: `${at} has too many modifier groups` };
  for (const [gi, mod] of item.modifiers.entries()) {
    const g = `${at}.modifiers[${gi}]`;
    if (
      !isObj(mod) || !isStr(mod.id, 64) || !REF.test(String(mod.id)) || !isStr(mod.name, 500) ||
      !(mod.type === 'SINGLE_CHOICE' || mod.type === 'MULTI_CHOICE') || typeof mod.required !== 'boolean' ||
      !isInt(mod.min) || !(mod.max === null || isInt(mod.max)) || !isInt(mod.order) || !Array.isArray(mod.options) ||
      mod.options.length > 200
    ) {
      return { ok: false, error: `${g} is malformed` };
    }
    for (const [oi, opt] of mod.options.entries()) {
      if (
        !isObj(opt) || !isStr(opt.id, 64) || !REF.test(String(opt.id)) || !isStr(opt.name, 500) || !isInt(opt.priceMinor) ||
        typeof opt.isAvailable !== 'boolean' || typeof opt.isDefault !== 'boolean' || !isInt(opt.order)
      ) {
        return { ok: false, error: `${g}.options[${oi}] is malformed` };
      }
    }
  }
  return { ok: true };
}

// ─────────────────────────── Conversion ───────────────────────────

export interface NormalizedOption { ref: string; name: string; priceDeltaEgp: number; available: boolean; isDefault: boolean; sort: number }
export interface NormalizedModifier { ref: string; name: string; required: boolean; min: number; max: number; sort: number; options: NormalizedOption[] }
export interface NormalizedItem {
  ref: string; name: string; description: string; priceEgp: number; image: string; available: boolean;
  flags: ('vegan' | 'spicy')[]; sort: number; modifiers: NormalizedModifier[];
}
export interface NormalizedSection { ref: string; name: string; sort: number; items: NormalizedItem[] }
export interface NormalizedMenu { sections: NormalizedSection[] }

export interface SyncWarning { kind: 'skipped_item' | 'skipped_option' | 'skipped_group' | 'renamed' | 'merged_section' | 'truncated'; message: string }

/** EGP per one unit of the source currency; 1 for EGP. */
export function toWholeEgp(minor: number, rate: number): number {
  return Math.round((minor / 100) * rate);
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

const english = <T extends { name?: string }>(base: string, translations: Record<string, T> | undefined) =>
  clean(translations?.en?.name) || clean(base);

/** "Water", "Water" → "Water", "Water (2)" — the catalog requires unique names per scope. */
function uniqueName(name: string, used: Set<string>, max: number, warnings: SyncWarning[], scope: string): string {
  let candidate = name;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = clip(name, max - suffix.length) + suffix;
    n += 1;
  }
  if (candidate !== name) warnings.push({ kind: 'renamed', message: `“${name}” appears twice in ${scope}; the second is imported as “${candidate}”.` });
  used.add(candidate.toLowerCase());
  return candidate;
}

const isHttpsImage = (url: string | null) => {
  if (!url || url.length > 2048) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

export function convertMenu(menu: MenyoMenu, rate: number): { menu: NormalizedMenu; warnings: SyncWarning[] } {
  const warnings: SyncWarning[] = [];
  const sectionsByName = new Map<string, NormalizedSection>();
  const sections: NormalizedSection[] = [];
  const usedItemNames = new Map<NormalizedSection, Set<string>>();

  for (const m of menu.menus) {
    for (const cat of [...m.categories].sort((a, b) => a.order - b.order)) {
      const name = clip(english(cat.name, cat.translations), 120);
      if (!name) continue;
      const key = name.toLowerCase();
      let section = sectionsByName.get(key);
      if (section) {
        warnings.push({ kind: 'merged_section', message: `Categories named “${name}” in more than one menu are combined into one SharmEats section.` });
      } else {
        section = { ref: cat.id, name, sort: sections.length, items: [] };
        sections.push(section);
        sectionsByName.set(key, section);
        usedItemNames.set(section, new Set());
      }
      for (const item of [...cat.items].sort((a, b) => a.order - b.order)) {
        const itemName = clip(english(item.name, item.translations), 160);
        if (!itemName) continue;
        const price = toWholeEgp(item.priceMinor, rate);
        if (price < PRICE_MIN || price > PRICE_MAX) {
          warnings.push({
            kind: 'skipped_item',
            message: price < PRICE_MIN
              ? `“${itemName}” is free on Menyo; SharmEats items need a price, so it was skipped.`
              : `“${itemName}” costs ${price} EGP, above SharmEats' ${PRICE_MAX} EGP limit, so it was skipped.`,
          });
          continue;
        }
        const description = clip(clean(item.translations?.en?.description ?? item.description), 1000);
        const flags: ('vegan' | 'spicy')[] = [];
        if (item.isVegan) flags.push('vegan');
        if (item.spicyLevel > 0) flags.push('spicy');

        const modifiers: NormalizedModifier[] = [];
        const usedGroupNames = new Set<string>();
        const groups = [...item.modifiers].sort((a, b) => a.order - b.order);
        if (groups.length > MAX_GROUPS) {
          warnings.push({ kind: 'truncated', message: `“${itemName}” has ${groups.length} choice groups; the first ${MAX_GROUPS} were imported.` });
        }
        for (const mod of groups.slice(0, MAX_GROUPS)) {
          const options: NormalizedOption[] = [];
          const usedOptionNames = new Set<string>();
          const sortedOptions = [...mod.options].sort((a, b) => a.order - b.order);
          if (sortedOptions.length > MAX_OPTIONS) {
            warnings.push({ kind: 'truncated', message: `“${itemName} → ${mod.name}” has ${sortedOptions.length} options; the first ${MAX_OPTIONS} were imported.` });
          }
          for (const opt of sortedOptions.slice(0, MAX_OPTIONS)) {
            const optName = clip(clean(opt.name), 160);
            if (!optName) continue;
            const delta = toWholeEgp(opt.priceMinor, rate);
            if (Math.abs(delta) > DELTA_BOUND) {
              warnings.push({ kind: 'skipped_option', message: `“${itemName} → ${optName}” changes the price by ${delta} EGP, past SharmEats' ±${DELTA_BOUND} EGP limit, so it was skipped.` });
              continue;
            }
            options.push({
              ref: opt.id,
              name: uniqueName(optName, usedOptionNames, 160, warnings, `“${itemName} → ${mod.name}”`),
              priceDeltaEgp: delta,
              available: opt.isAvailable,
              isDefault: opt.isDefault,
              sort: options.length,
            });
          }
          const groupName = clip(clean(mod.name), 120);
          if (options.length === 0 || !groupName) {
            warnings.push({ kind: 'skipped_group', message: `“${itemName} → ${mod.name || 'choices'}” has no importable options, so it was skipped.` });
            continue;
          }
          const single = mod.type === 'SINGLE_CHOICE';
          let max = Math.min(50, Math.max(1, single ? 1 : (mod.max ?? options.length)));
          let min = Math.max(0, Math.min(50, mod.min));
          if (mod.required) min = Math.max(1, min);
          if (min > max) max = min;
          min = Math.min(min, options.length);
          max = Math.min(Math.max(max, min, 1), Math.max(options.length, 1));
          modifiers.push({
            ref: mod.id,
            name: uniqueName(groupName, usedGroupNames, 120, warnings, `“${itemName}”`),
            required: mod.required || min > 0,
            min,
            max,
            sort: modifiers.length,
            options,
          });
        }

        section.items.push({
          ref: item.id,
          name: uniqueName(itemName, usedItemNames.get(section)!, 160, warnings, `section “${section.name}”`),
          description,
          priceEgp: price,
          image: isHttpsImage(item.imageUrl) ? item.imageUrl! : '',
          available: !item.isSoldOut,
          flags,
          sort: section.items.length,
          modifiers,
        });
      }
    }
  }
  return { menu: { sections: sections.filter((s) => s.items.length > 0) }, warnings };
}

// ─────────────────────────── Preview diff ───────────────────────────

export interface CatalogSection { id: string; name: string; external_ref: string | null }
export interface CatalogItem {
  id: string; section_id: string; name: string; price_egp: number; is_available: boolean;
  description: string; external_ref: string | null;
}

/**
 * `key` identifies the dish, not its name: the Menyo item ref for incoming
 * dishes, `catalog:<id>` for retired ones. Names repeat across sections
 * ("Large pizza" under Pizza and Offers), so counting and listing go by key.
 */
export interface MenuDiff {
  newSections: string[];
  added: { key: string; name: string; section: string; priceEgp: number }[];
  linked: { key: string; name: string; section: string }[];
  priceChanged: { key: string; name: string; section: string; from: number; to: number }[];
  renamed: { key: string; section: string; from: string; to: string }[];
  availability: { key: string; name: string; section: string; available: boolean }[];
  retired: { key: string; name: string }[];
  unchanged: number;
  total: number;
}

/**
 * SHA-256 of the converted menu (names, EGP prices after FX, availability,
 * options). Preview hands it out; apply refuses if Menyo's menu or the FX
 * rate changed since, so what a manager approved is exactly what is applied.
 */
export async function menuFingerprint(menu: NormalizedMenu): Promise<string> {
  // Image query strings are dropped: a CDN that signs or versions URLs per
  // request would otherwise make every apply look like a changed menu.
  const stable = {
    sections: menu.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, image: i.image.split('?')[0] })) })),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(stable));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const isFingerprint = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

export function diffMenu(next: NormalizedMenu, current: { sections: CatalogSection[]; items: CatalogItem[] }): MenuDiff {
  const diff: MenuDiff = { newSections: [], added: [], linked: [], priceChanged: [], renamed: [], availability: [], retired: [], unchanged: 0, total: 0 };
  // Same adoption rule as apply_menyo_menu_sync: a row whose Menyo id is not
  // in this payload (deleted on Menyo) is adoptable by name, like an unlinked one.
  const incomingSections = new Set(next.sections.map((s) => s.ref));
  const incomingItems = new Set(next.sections.flatMap((s) => s.items.map((i) => i.ref)));
  const adoptable = (ref: string | null, incoming: Set<string>) => !ref || !incoming.has(ref);
  const sectionByRef = new Map(current.sections.filter((s) => s.external_ref).map((s) => [s.external_ref!, s]));
  const adoptableSectionByName = new Map<string, CatalogSection>();
  for (const s of [...current.sections].sort((a, b) => Number(!!a.external_ref) - Number(!!b.external_ref))) {
    const key = s.name.trim().toLowerCase();
    if (adoptable(s.external_ref, incomingSections) && !adoptableSectionByName.has(key)) adoptableSectionByName.set(key, s);
  }
  const itemByRef = new Map(current.items.filter((i) => i.external_ref).map((i) => [i.external_ref!, i]));
  const seen = new Set<string>();

  for (const section of next.sections) {
    const existing = sectionByRef.get(section.ref) ?? adoptableSectionByName.get(section.name.toLowerCase());
    if (!existing) diff.newSections.push(section.name);
    for (const item of section.items) {
      diff.total += 1;
      seen.add(item.ref);
      let match = itemByRef.get(item.ref);
      if (!match && existing) {
        match = current.items.find(
          (i) =>
            adoptable(i.external_ref, incomingItems) &&
            i.section_id === existing.id &&
            i.name.trim().toLowerCase() === item.name.toLowerCase(),
        );
        if (match) diff.linked.push({ key: item.ref, name: item.name, section: section.name });
      }
      if (!match) {
        diff.added.push({ key: item.ref, name: item.name, section: section.name, priceEgp: item.priceEgp });
        continue;
      }
      let changed = false;
      if (match.price_egp !== item.priceEgp) {
        diff.priceChanged.push({ key: item.ref, name: item.name, section: section.name, from: match.price_egp, to: item.priceEgp });
        changed = true;
      }
      if (match.name !== item.name) {
        diff.renamed.push({ key: item.ref, section: section.name, from: match.name, to: item.name });
        changed = true;
      }
      if (match.is_available !== item.available) {
        diff.availability.push({ key: item.ref, name: item.name, section: section.name, available: item.available });
        changed = true;
      }
      if (!changed) diff.unchanged += 1;
    }
  }
  const adopted = new Set(diff.linked.map((l) => l.name.toLowerCase()));
  for (const item of current.items) {
    if (item.external_ref && !seen.has(item.external_ref) && item.is_available && !adopted.has(item.name.trim().toLowerCase())) {
      diff.retired.push({ key: `catalog:${item.id}`, name: item.name });
    }
  }
  return diff;
}
