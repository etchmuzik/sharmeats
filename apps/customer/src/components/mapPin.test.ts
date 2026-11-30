import { describe, expect, it } from 'vitest';
import { parsePin } from './mapPin';

describe('browser delivery coordinates', () => {
  it('accepts decimal degrees and a keyboard decimal comma', () => {
    expect(parsePin(' 27,9158 ', '34.3299')).toEqual({ lat: 27.9158, lng: 34.3299 });
    expect(parsePin('-90', '+180')).toEqual({ lat: -90, lng: 180 });
  });

  it.each([['', '0'], ['90.01', '0'], ['0', '-180.01'], ['0x10', '0'], ['1e2', '5'], ['0', 'Infinity']])(
    'rejects invalid geographic coordinates (%s, %s)', (lat, lng) => expect(parsePin(lat, lng)).toBeNull(),
  );
});
