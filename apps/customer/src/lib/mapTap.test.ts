import { expect, it } from 'vitest';
import { tapLandsOnStreetMap, type StackNode } from './mapTap';

const tile = (streetTile: string, loaded = true): StackNode =>
  ({ dataset: { streetTile }, complete: loaded, naturalWidth: loaded ? 256 : 0, tagName: 'IMG' });
const failed: StackNode = { dataset: { streetTile: 'unavailable' }, tagName: 'SPAN' };
const overlay: StackNode = { dataset: {}, tagName: 'DIV' };

it('places a pin on a loaded street tile', () => {
  expect(tapLandsOnStreetMap([overlay, tile('active')], true)).toBe(true);
  expect(tapLandsOnStreetMap([overlay, tile('active')], false)).toBe(true);
});

it('ignores a tap on a failed tile even before the outage is registered', () => {
  // During a zoom, the old zoom's failed tiles stay on screen as inactive
  // spans while the new ones load, so the outage set can be briefly empty.
  expect(tapLandsOnStreetMap([overlay, failed], false)).toBe(false);
  expect(tapLandsOnStreetMap([failed, tile('previous')], false)).toBe(false);
});

it('requires a loaded active tile once an outage is known', () => {
  expect(tapLandsOnStreetMap([overlay, tile('active', false)], true)).toBe(false);
  expect(tapLandsOnStreetMap([overlay, tile('previous')], true)).toBe(false);
  expect(tapLandsOnStreetMap([overlay], true)).toBe(false);
});

it('keeps taps working while tiles are still loading normally', () => {
  expect(tapLandsOnStreetMap([overlay, tile('active', false)], false)).toBe(true);
});
