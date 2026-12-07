import { assert, assertEquals } from 'jsr:@std/assert@1';
import { convertMenu, diffMenu, menuFingerprint, parseMenyoMenu, toWholeEgp, type MenyoMenu } from './menu.ts';

function menu(overrides: Partial<MenyoMenu> = {}): MenyoMenu {
  return {
    schemaVersion: 1,
    place: { name: 'Fares', currency: 'EGP' },
    menus: [{
      id: 'menu_1',
      name: 'Main',
      categories: [{
        id: 'cat_grill', name: 'مشويات', order: 0, translations: { en: { name: 'Grill' } },
        items: [
          {
            id: 'item_mixed', name: 'مشكل', description: null, priceMinor: 42000, imageUrl: 'https://cdn/x.jpg',
            isSoldOut: false, isVegan: false, spicyLevel: 2, order: 0,
            translations: { en: { name: 'Mixed grill', description: 'Lamb & chicken' } },
            modifiers: [{
              id: 'mod_size', name: 'Size', type: 'SINGLE_CHOICE', required: true, min: 0, max: null, order: 0,
              options: [
                { id: 'opt_l', name: 'Large', priceMinor: 5000, isAvailable: true, isDefault: false, order: 0 },
                { id: 'opt_r', name: 'Regular', priceMinor: 0, isAvailable: true, isDefault: true, order: 1 },
              ],
            }],
          },
          { id: 'item_water', name: 'Water', description: '', priceMinor: 0, imageUrl: null, isSoldOut: false, isVegan: true, spicyLevel: 0, order: 1, translations: {}, modifiers: [] },
          { id: 'item_cola', name: 'Cola', description: '', priceMinor: 3000, imageUrl: 'http://insecure/x.jpg', isSoldOut: true, isVegan: true, spicyLevel: 0, order: 2, translations: {}, modifiers: [] },
          { id: 'item_cola2', name: 'cola', description: '', priceMinor: 3500, imageUrl: null, isSoldOut: false, isVegan: false, spicyLevel: 0, order: 3, translations: {}, modifiers: [] },
        ],
      }],
    }],
    ...overrides,
  };
}

Deno.test('parseMenyoMenu accepts the contract and refuses malformed payloads', () => {
  assert(parseMenyoMenu(menu()).ok);
  assertEquals(parseMenyoMenu({ ...menu(), schemaVersion: 2 }).ok, false);
  assertEquals(parseMenyoMenu({ ...menu(), place: { name: 'x', currency: 'egp' } }).ok, false);
  const bad = menu();
  (bad.menus[0].categories[0].items[0] as unknown as Record<string, unknown>).priceMinor = '420';
  assertEquals(parseMenyoMenu(bad).ok, false);
  const badRef = menu();
  badRef.menus[0].categories[0].items[0].id = "x'; drop table";
  assertEquals(parseMenyoMenu(badRef).ok, false);
});

Deno.test('converts to English names, whole EGP, catalog-safe flags and images', () => {
  const { menu: out, warnings } = convertMenu(menu(), 1);
  const section = out.sections[0];
  assertEquals(section.name, 'Grill');
  const mixed = section.items[0];
  assertEquals(mixed.name, 'Mixed grill');
  assertEquals(mixed.description, 'Lamb & chicken');
  assertEquals(mixed.priceEgp, 420);
  assertEquals(mixed.flags, ['spicy']);
  assertEquals(mixed.modifiers[0].min, 1); // required single choice
  assertEquals(mixed.modifiers[0].max, 1);
  assertEquals(mixed.modifiers[0].options.map((o) => o.priceDeltaEgp), [50, 0]);
  // free water skipped with a warning
  assert(!section.items.some((i) => i.ref === 'item_water'));
  assert(warnings.some((w) => w.kind === 'skipped_item' && w.message.includes('Water')));
  // sold-out cola arrives unavailable, insecure image dropped
  const cola = section.items.find((i) => i.ref === 'item_cola')!;
  assertEquals(cola.available, false);
  assertEquals(cola.image, '');
  assertEquals(cola.flags, ['vegan']);
  // case-insensitive duplicate name made unique
  assertEquals(section.items.find((i) => i.ref === 'item_cola2')!.name, 'cola (2)');
});

Deno.test('converts foreign currency with the FX rate and skips option deltas past ±2000 EGP', () => {
  const usd = menu({ place: { name: 'Fares', currency: 'USD' } });
  const mixed = usd.menus[0].categories[0].items[0];
  mixed.priceMinor = 850; // $8.50 at 49 EGP/USD = 416.5 → 417 EGP
  mixed.modifiers[0].options[0].priceMinor = 5000; // $50 = 2,450 EGP, past the bound
  const { menu: out, warnings } = convertMenu(usd, 49);
  const item = out.sections[0].items.find((i) => i.ref === 'item_mixed')!;
  assertEquals(item.priceEgp, 417);
  assertEquals(toWholeEgp(850, 49), 417);
  assertEquals(item.modifiers[0].options.map((o) => o.ref), ['opt_r']);
  assert(warnings.some((w) => w.kind === 'skipped_option' && w.message.includes('Large')));
});

Deno.test('items priced above the SharmEats limit are skipped, not clamped', () => {
  const pricey = menu({ place: { name: 'Fares', currency: 'USD' } });
  const { menu: out, warnings } = convertMenu(pricey, 49);
  assert(!out.sections.flatMap((s) => s.items).some((i) => i.ref === 'item_mixed')); // $420 ≈ 20,580 EGP
  assert(warnings.some((w) => w.kind === 'skipped_item' && w.message.includes('10000')));
});

Deno.test('same-named categories across menus merge into one section', () => {
  const two = menu();
  two.menus.push({
    id: 'menu_2', name: 'Lunch',
    categories: [{ id: 'cat_grill2', name: 'Grill', order: 0, translations: {}, items: [
      { id: 'item_kofta', name: 'Kofta', description: '', priceMinor: 20000, imageUrl: null, isSoldOut: false, isVegan: false, spicyLevel: 0, order: 0, translations: {}, modifiers: [] },
    ] }],
  });
  const { menu: out, warnings } = convertMenu(two, 1);
  assertEquals(out.sections.length, 1);
  assert(out.sections[0].items.some((i) => i.ref === 'item_kofta'));
  assert(warnings.some((w) => w.kind === 'merged_section'));
});

Deno.test('diff adopts a section and item whose Menyo ids vanished (deleted and recreated on Menyo)', () => {
  const { menu: next } = convertMenu(menu(), 1);
  const diff = diffMenu(next, {
    sections: [{ id: 's1', name: 'Grill', external_ref: 'cat_deleted_on_menyo' }],
    items: [{ id: 'i1', section_id: 's1', name: 'Mixed grill', price_egp: 420, is_available: true, description: '', external_ref: 'item_deleted' }],
  });
  assertEquals(diff.newSections, []);
  assertEquals(diff.linked.map((l) => l.name), ['Mixed grill']);
  assertEquals(diff.retired, []);
});

Deno.test('diff matches by Menyo id first, then adopts an unlinked same-name item', () => {
  const { menu: next } = convertMenu(menu(), 1);
  const diff = diffMenu(next, {
    sections: [{ id: 's1', name: 'grill', external_ref: null }],
    items: [
      { id: 'i1', section_id: 's1', name: 'Mixed Grill', price_egp: 300, is_available: true, description: '', external_ref: null },
      { id: 'i2', section_id: 's1', name: 'Gone', price_egp: 10, is_available: true, description: '', external_ref: 'item_old' },
      { id: 'i3', section_id: 's1', name: 'Cola', price_egp: 30, is_available: true, description: '', external_ref: 'item_cola' },
    ],
  });
  assertEquals(diff.newSections, []);
  assertEquals(diff.linked.map((l) => l.name), ['Mixed grill']);
  assertEquals(diff.priceChanged, [{ key: 'item_mixed', name: 'Mixed grill', section: 'Grill', from: 300, to: 420 }]);
  assertEquals(diff.renamed, [{ key: 'item_mixed', section: 'Grill', from: 'Mixed Grill', to: 'Mixed grill' }]);
  assertEquals(diff.availability, [{ key: 'item_cola', name: 'Cola', section: 'Grill', available: false }]);
  assertEquals(diff.added.map((a) => a.name), ['cola (2)']);
  assertEquals(diff.retired, [{ key: 'catalog:i2', name: 'Gone' }]);
});

Deno.test('diff keys dishes by identity, so the same name in two sections stays two dishes', () => {
  const twoSections = menu({
    menus: [{
      id: 'menu_1', name: 'Main', categories: [
        { id: 'cat_pizza', name: 'Pizza', order: 0, translations: {}, items: [
          { id: 'item_pizza_l', name: 'Large pizza', description: '', priceMinor: 20000, imageUrl: null, isSoldOut: false, isVegan: false, spicyLevel: 0, order: 0, translations: {}, modifiers: [] },
        ] },
        { id: 'cat_offers', name: 'Offers', order: 1, translations: {}, items: [
          { id: 'item_offer_l', name: 'Large pizza', description: '', priceMinor: 15000, imageUrl: null, isSoldOut: false, isVegan: false, spicyLevel: 0, order: 0, translations: {}, modifiers: [] },
        ] },
      ],
    }],
  });
  const { menu: next } = convertMenu(twoSections, 1);
  const diff = diffMenu(next, {
    sections: [
      { id: 's1', name: 'Pizza', external_ref: 'cat_pizza' },
      { id: 's2', name: 'Offers', external_ref: 'cat_offers' },
    ],
    items: [
      { id: 'i1', section_id: 's1', name: 'Large pizza', price_egp: 180, is_available: true, description: '', external_ref: 'item_pizza_l' },
      { id: 'i2', section_id: 's2', name: 'Large pizza', price_egp: 140, is_available: true, description: '', external_ref: 'item_offer_l' },
    ],
  });
  assertEquals(diff.priceChanged.map((p) => [p.key, p.section, p.to]), [['item_pizza_l', 'Pizza', 200], ['item_offer_l', 'Offers', 150]]);
});

Deno.test('fingerprint changes with what is applied, not with signed image URLs', async () => {
  const { menu: base } = convertMenu(menu(), 1);
  const fp = await menuFingerprint(base);
  assertEquals(fp, await menuFingerprint(convertMenu(menu(), 1).menu));
  const signed = { sections: base.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, image: i.image ? `${i.image}?sig=abc&exp=1` : '' })) })) };
  assertEquals(await menuFingerprint(signed), fp);
  const repriced = { sections: base.sections.map((s) => ({ ...s, items: s.items.map((i, n) => (n === 0 ? { ...i, priceEgp: i.priceEgp + 1 } : i)) })) };
  assert((await menuFingerprint(repriced)) !== fp);
});
