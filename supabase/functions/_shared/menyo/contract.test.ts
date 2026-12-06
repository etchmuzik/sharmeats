/**
 * Cross-repo contract: fixtures/menyo-menu-export.json was produced by Menyo's
 * real buildMenuExport (menyo-pro src/server/services/sharmeats/menu-export.ts).
 * If Menyo changes the export shape, SharmEats' parser must still accept it.
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';
import exported from './fixtures/menyo-menu-export.json' with { type: 'json' };
import { convertMenu, parseMenyoMenu } from './menu.ts';

Deno.test('the real Menyo export parses and converts', () => {
  const parsed = parseMenyoMenu(exported);
  assert(parsed.ok, parsed.ok ? '' : parsed.error);
  const { menu, warnings } = convertMenu(parsed.menu, 1);
  const item = menu.sections[0].items[0];
  assertEquals(menu.sections[0].name, 'Grill'); // English is the main language
  assertEquals(item.name, 'Mixed grill');
  assertEquals(item.priceEgp, 420);
  assertEquals(item.flags, ['spicy']);
  assertEquals(item.modifiers[0].options.map((o) => o.priceDeltaEgp), [50, -5]); // discount option survives
  assert(warnings.some((w) => w.message.includes('Water'))); // free item is skipped, not imported at 0
});
