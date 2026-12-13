import { describe, expect, it } from 'vitest';
import { phoneDigits, toE164, toLatinDigits } from './phoneInput';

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

describe('Arabic digits', () => {
  it.each([
    // Arabic-Indic, as typed on an Arabic keyboard.
    ['٠١٠٠١٢٣٤٥٦٧', '+201001234567'],
    ['+٢٠ ١٠٠ ١٢٣ ٤٥٦٧', '+201001234567'],
    ['٠٠٤٤ ٧٧٠٠ ٩٠٠١٢٣', '+447700900123'],
    // Eastern Arabic (Persian/Urdu keyboards).
    ['۰۱۰۰۱۲۳۴۵۶۷', '+201001234567'],
    // Mixed scripts in one value.
    ['+20 ١٠٠ 123 ٤٥٦٧', '+201001234567'],
  ])('normalizes %s to %s', (typed, expected) => {
    expect(toE164(typed)).toBe(expected);
  });

  it('keeps every digit when counting a typed number', () => {
    expect(phoneDigits('٠١٠٠١٢٣٤٥٦٧')).toBe('01001234567');
    expect(phoneDigits('۰۱۰ ۰۱۲۳ ۴۵۶۷')).toBe('01001234567');
    expect(phoneDigits('+20 (100) 123-4567')).toBe('201001234567');
  });

  it('rewrites only digits and leaves other text alone', () => {
    expect(toLatinDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(toLatinDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(toLatinDigits('رقم ٥')).toBe('رقم 5');
    expect(toLatinDigits('+٢٠ ۱۰۰ ۱۲۳ ۴۵۶۷')).toBe('+20 100 123 4567');
  });

  it('handles pasted codes in both scripts without dropping leading zeroes', () => {
    expect(phoneDigits('٠١٢ ۳۴۵')).toBe('012345');
    expect(phoneDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(phoneDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
  });
});
