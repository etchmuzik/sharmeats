import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/react-native', () => ({
  init: vi.fn(),
  setUser: vi.fn(),
  captureException: vi.fn(),
}));

import { normaliseError } from './crash';

describe('restaurant crash telemetry redaction', () => {
  it('keeps only a safe PostgREST code, never a PII-bearing backend payload', () => {
    const { error, extra } = normaliseError({
      code: '23505',
      details: 'Key (phone)=(+201234567890) already exists.',
      hint: 'Remove the duplicate address.',
      message: 'duplicate key value violates unique constraint',
    });

    expect(error.message).toBe('Operation failed');
    expect(error.name).toBe('PostgrestError 23505');
    expect(extra).toEqual({ code: '23505' });
    expect(JSON.stringify({ error, extra })).not.toContain('+201234567890');
  });

  it('redacts a real Error because SDK messages can echo customer input', () => {
    const { error } = normaliseError(new TypeError('delivery for room 812; token=secret'));

    expect(error.name).toBe('TypeError');
    expect(error.message).toBe('Operation failed');
    expect(JSON.stringify({ error })).not.toContain('room 812');
    expect(JSON.stringify({ error })).not.toContain('secret');
  });

  it('names our own step and the HTTP status, and refuses anything else as a step', () => {
    const { error, extra } = normaliseError(Object.assign(new Error('no user +201234567890'), { status: 502 }), 'signin.sendOtp');
    expect(error.message).toBe('signin.sendOtp failed (502)');
    expect(extra).toEqual({ status: 502 });
    expect(normaliseError(new Error('x'), 'room 812, +201234567890').error.message).toBe('Operation failed');
    expect(normaliseError({ status: '+201234567890' }, 'otp.verify').error.message).toBe('otp.verify failed');
  });
});
