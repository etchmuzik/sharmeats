import { describe, expect, it } from 'vitest';
import { availableToCustomer, defaultBatchLimit, kitchenContactPhone, wholeNumber } from './bookingInputs';

describe('private booking callback numbers', () => {
  it.each([
    ['010 0123 4567', '+201001234567'],
    ['٠١٠٠١٢٣٤٥٦٧', '+201001234567'],
    ['+٢٠ ٠١٠٠ ١٢٣ ٤٥٦٧', '+201001234567'],
    ['۰۰۴۴ ۷۷۰۰ ۹۰۰۱۲۳', '+447700900123'],
    ['+44 (7700) 900-123', '+447700900123'],
    ['+12345678', '+12345678'],
    ['+123456789012345', '+123456789012345'],
  ])('normalizes %s for the booking RPC', (input, expected) => {
    expect(kitchenContactPhone(input)).toBe(expected);
  });

  it.each(['', '  ', 'guest', '+1234567', '+1234567890123456', '07700 900123',
    'abc+447700900123', '12345678ext9', '++447700900123', '+44+7700900123', '+0000000000'])(
    'refuses invalid phone %s', input => expect(kitchenContactPhone(input)).toBeNull(),
  );
});

describe('batch limits', () => {
  it('defaults to four and follows smaller batches until the cook edits it', () => {
    expect(defaultBatchLimit(NaN)).toBe('4');
    expect(defaultBatchLimit(500)).toBe('4');
    expect(defaultBatchLimit(4)).toBe('4');
    expect(defaultBatchLimit(3)).toBe('3');
    expect(defaultBatchLimit(1)).toBe('1');
  });

  it('requires an integer from one up to the batch size', () => {
    for (const value of ['', '0', '-1', '1.5', '1e1', '31']) expect(wholeNumber(value, 30)).toBeNull();
    expect(wholeNumber('١', 30)).toBe(1);
    expect(wholeNumber('۳۰', 30)).toBe(30);
  });

  it('constrains the quantity by stock and the remaining per-customer allowance', () => {
    const batch = { portions_left: 12, max_per_customer: 4, customer_remaining: 2 };
    expect(availableToCustomer(batch)).toBe(2);
    expect(availableToCustomer({ portions_left: 12 } as typeof batch)).toBeNull();
    expect(availableToCustomer({ ...batch, portions_left: 1 })).toBe(1);
    expect(availableToCustomer({ ...batch, customer_remaining: 0 })).toBe(0);
    expect(availableToCustomer({ ...batch, customer_remaining: 10 })).toBe(4);
    expect(wholeNumber('3', availableToCustomer(batch) ?? 0)).toBeNull();
  });
});
