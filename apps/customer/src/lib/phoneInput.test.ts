import { describe, expect, it } from 'vitest';
import { toE164 } from './phoneInput';

describe('toE164', () => {
  it.each([
    ['+20 100 123 4567', '+201001234567'],
    ['+44 7700 900123', '+447700900123'],
    ['+7 (912) 345-67-89', '+79123456789'],
    ['0049 151 23456789', '+4915123456789'],
    ['01001234567', '+201001234567'],
    ['  010 0123 4567 ', '+201001234567'],
    ['447700900123', '+447700900123'],
  ])('normalizes %s to %s', (typed, expected) => {
    expect(toE164(typed)).toBe(expected);
  });

  // The sign-in field starts with a literal "+", so customers type after it.
  it.each([
    ['+01001234567', '+201001234567'],
    ['+010 0123 4567', '+201001234567'],
    ['+0044 7700 900123', '+447700900123'],
    ['+00201001234567', '+201001234567'],
    ['+20 0100 123 4567', '+201001234567'],
  ])('normalizes %s typed after the default + to %s', (typed, expected) => {
    expect(toE164(typed)).toBe(expected);
  });

  it('only reads a leading 0 as Egyptian when it is a full Egyptian mobile', () => {
    // A tourist who leaves out the country code must not be sent to a +20 number.
    expect(toE164('07700 900123')).toBe('+07700900123');
    expect(toE164('+07700 900123')).toBe('+07700900123');
  });
});
