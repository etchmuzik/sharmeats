import { assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import { joinRefusal, listedPlaces, temporaryPassword } from './logic.ts';

Deno.test('only refusals the page knows are passed on', () => {
  assertEquals(joinRefusal({ code: '23514', message: 'ALREADY_LISTED' }), 'already_listed');
  assertEquals(joinRefusal({ code: '23514', message: 'new row violates check constraint' }), null);
  assertEquals(joinRefusal({ code: '42883', message: 'ALREADY_LISTED' }), null);
});

Deno.test('only names and areas of listings are passed on', () => {
  assertEquals(listedPlaces('[{"name":"Fixture Grill House","area":"naama","phone":"1"}]'), [{ name: 'Fixture Grill House', area: 'naama' }]);
  for (const bad of [null, undefined, '', 'x', '{}', '[1,null]']) assertEquals(listedPlaces(bad), []);
});

Deno.test('a temporary password is long and new each time', () => {
  assertMatch(temporaryPassword(), /^[0-9a-f]{48}$/);
  assertNotEquals(temporaryPassword(), temporaryPassword());
});
