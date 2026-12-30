import { assertEquals } from 'jsr:@std/assert@1';
import { cleanQuery, isGoogleLink, isShortMapLink, searchUrl, toPlaces } from './logic.ts';

Deno.test('only Google short map links may be fetched', () => {
  assertEquals(isShortMapLink('https://maps.app.goo.gl/AbC123'), true);
  assertEquals(isShortMapLink('https://goo.gl/maps/AbC123'), true);
  for (const bad of [
    'http://maps.app.goo.gl/AbC123', 'https://goo.gl/AbC123', 'https://maps.app.goo.gl.evil.example/x',
    'https://maps.app.goo.gl@evil.example/x', 'https://maps.app.goo.gl:8443/x', 'https://127.0.0.1/', 'file:///etc/passwd', 'x',
  ]) assertEquals(isShortMapLink(bad), false, bad);
});

Deno.test('only a Google address is handed back', () => {
  assertEquals(isGoogleLink('https://www.google.com/maps/place/X/@27.9,34.3,17z'), true);
  assertEquals(isGoogleLink('https://maps.google.com/?q=27.9,34.3'), true);
  assertEquals(isGoogleLink('https://www.google.com.eg/maps'), true);
  assertEquals(isGoogleLink('https://google.com.evil.example/maps'), false);
  assertEquals(isGoogleLink('https://notgoogle.com/maps'), false);
});

Deno.test('search words are bounded and stay inside Sharm', () => {
  assertEquals(cleanQuery('  Old   Market '), 'Old Market');
  assertEquals(cleanQuery('ab'), null);
  assertEquals(cleanQuery('x'.repeat(121)), null);
  assertEquals(cleanQuery(5), null);
  const url = new URL(searchUrl('السوق القديم', 'ar'));
  assertEquals(url.hostname, 'nominatim.openstreetmap.org');
  assertEquals(url.searchParams.get('bounded'), '1');
  assertEquals(url.searchParams.get('viewbox'), '34.2,28.35,34.7,27.7');
});

Deno.test('results outside Sharm or without a point are dropped', () => {
  assertEquals(toPlaces([
    { display_name: 'Old Market, Sharm El Sheikh, South Sinai, Egypt, 46619', lat: '27.866', lon: '34.295' },
    { display_name: 'Cairo', lat: '30.04', lon: '31.23' },
    { display_name: 'No point' }, null,
  ]), [{ label: 'Old Market, Sharm El Sheikh, South Sinai, Egypt', lat: 27.866, lng: 34.295 }]);
  assertEquals(toPlaces({ error: 'busy' }), []);
});
