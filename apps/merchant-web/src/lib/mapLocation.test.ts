import { describe, expect, it } from 'vitest';
import { inSharm, placeNameInLink, project, readMapInput, readZoneCentre, tilesFor, unproject } from './mapLocation';

const door = { lat: 27.915817, lng: 34.32995 };

describe('readMapInput', () => {
  it.each([
    ['coordinates as Google Maps copies them', '27.915817, 34.32995'],
    ['coordinates in brackets', '(27.915817,34.32995)'],
    ['coordinates split by a space', '27.915817 34.32995'],
    ['Arabic digits and separators', '٢٧٫٩١٥٨١٧، ٣٤٫٣٢٩٩٥'],
    ['a dropped pin link', 'https://www.google.com/maps/search/27.915817,+34.32995?entry=tts'],
    ['a q link', 'https://maps.google.com/?q=27.915817,34.32995&z=17'],
    ['an encoded query link', 'https://www.google.com/maps/search/?api=1&query=27.915817%2C34.32995'],
    ['a place link, where the pin wins over the view', 'https://www.google.com/maps/place/Fish+Grill/@27.9000,34.3000,17z/data=!3m1!4b1!4m6!3m5!1s0x1:0x2!8m2!3d27.915817!4d34.32995!16s'],
    ['a shared name and link', 'Fish Grill\nhttps://www.google.com/maps/place/x/data=!3d27.915817!4d34.32995'],
  ])('reads %s', (_name, value) => {
    expect(readMapInput(value)).toEqual({ kind: 'point', point: door, exact: true });
  });

  it('reads degrees, minutes and seconds', () => {
    const read = readMapInput(`27°54'56.9"N 34°19'47.8"E`);
    expect(read).toMatchObject({ kind: 'point', exact: true });
    if (read?.kind === 'point') {
      expect(read.point.lat).toBeCloseTo(27.915806, 5);
      expect(read.point.lng).toBeCloseTo(34.329944, 5);
    }
  });

  it('never calls a view centre exact', () => {
    expect(readMapInput('https://www.google.com/maps/place/Fish+Grill/@27.915817,34.32995,17z'))
      .toEqual({ kind: 'point', point: door, exact: false });
  });

  it('keeps a short link to be resolved, and plain words to be searched', () => {
    expect(readMapInput('Fish Grill https://maps.app.goo.gl/AbC123')).toEqual({ kind: 'link', url: 'https://maps.app.goo.gl/AbC123' });
    expect(readMapInput('  شارع الملك بهلول  ')).toEqual({ kind: 'text', query: 'شارع الملك بهلول' });
    expect(readMapInput('12 King Street')).toEqual({ kind: 'text', query: '12 King Street' });
    expect(readMapInput('   ')).toBeNull();
  });
});

it('finds the place name when a link has no point', () => {
  expect(placeNameInLink('https://www.google.com/maps/place/Fish+Grill,+Old+Market,+Sharm/data=!4m2!3m1!1s0x1:0x2')).toBe('Fish Grill');
  expect(placeNameInLink('https://www.google.com/maps/place/%D8%A7%D9%84%D8%B3%D9%88%D9%82/data=x')).toBe('السوق');
  expect(placeNameInLink('https://maps.app.goo.gl/AbC123')).toBeNull();
  expect(placeNameInLink('nonsense')).toBeNull();
});

it('reads a zone centre and refuses anything else', () => {
  // SRID 4326 POINT(34.3267 27.9133), as the API returns it.
  const bytes = new DataView(new ArrayBuffer(16));
  bytes.setFloat64(0, 34.3267, true);
  bytes.setFloat64(8, 27.9133, true);
  const hex = Array.from(new Uint8Array(bytes.buffer), b => b.toString(16).padStart(2, '0')).join('');
  expect(readZoneCentre('0101000020E6100000' + hex)).toEqual({ lat: 27.9133, lng: 34.3267 });
  expect(readZoneCentre(null)).toBeNull();
  expect(readZoneCentre('0101000020E6100000')).toBeNull();
});

it('projects there and back, and covers the whole map with tiles', () => {
  const back = unproject(project(door, 17), 17);
  expect(back.lat).toBeCloseTo(door.lat, 5);
  expect(back.lng).toBeCloseTo(door.lng, 5);
  const tiles = tilesFor(door, 17, 340, 280);
  expect(Math.min(...tiles.map(t => t.left))).toBeLessThanOrEqual(0);
  expect(Math.max(...tiles.map(t => t.left + 256))).toBeGreaterThanOrEqual(340);
  expect(Math.min(...tiles.map(t => t.top))).toBeLessThanOrEqual(0);
  expect(Math.max(...tiles.map(t => t.top + 256))).toBeGreaterThanOrEqual(280);
  expect(inSharm(door)).toBe(true);
  expect(inSharm({ lat: 30.04, lng: 31.23 })).toBe(false);
});
