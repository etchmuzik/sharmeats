import { describe, expect, it } from 'vitest';
import { isChristmas } from './christmas';

describe('Christmas by the sea in Cairo', () => {
  it.each([
    ['2026-12-12T21:59:59.999Z', false],
    ['2026-12-12T22:00:00.000Z', true],
    ['2026-12-25T12:00:00.000Z', true],
    ['2027-01-07T21:59:59.999Z', true],
    ['2027-01-07T22:00:00.000Z', false],
    ['2027-12-25T12:00:00.000Z', false],
  ] as const)('at %s returns %s', (instant, expected) => {
    expect(isChristmas(Date.parse(instant))).toBe(expected);
  });
});
