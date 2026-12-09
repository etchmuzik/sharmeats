import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/react-native', () => ({
  init: vi.fn(),
  setUser: vi.fn(),
  captureException: vi.fn(),
}));

import { normaliseError } from './crash';

describe('driver crash telemetry redaction', () => {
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
});

describe('rider staging telemetry isolation', () => {
  it('ignores an inherited DSN and does not send events or identities', async () => {
    vi.resetModules();
    vi.stubEnv('EXPO_PUBLIC_SHARMEATS_RIDER_STAGING', '1');
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', 'https://inherited@example.invalid/1');
    try {
      const sentry = await import('@sentry/react-native');
      const crash = await import('./crash');
      crash.initCrashReporting();
      crash.identifyDriver('fixture-driver');
      crash.captureError(new Error('fixture'));
      crash.resetCrashUser();
      expect(sentry.init).not.toHaveBeenCalled();
      expect(sentry.setUser).not.toHaveBeenCalled();
      expect(sentry.captureException).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
