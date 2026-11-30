// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/nextjs', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  metrics: { distribution: vi.fn() },
}));

import { normaliseError } from './sentry';

describe('admin Sentry redaction', () => {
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

it('records only elapsed foreground queue time, surface and outcome when reporting is enabled', async () => {
  const { metrics } = await import('@sentry/nextjs');
  const record = vi.mocked(metrics.distribution);
  record.mockClear();
  const now = vi.spyOn(performance, 'now').mockReturnValue(250);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.resetModules();
    (await import('./sentry')).recordQueueSnapshot(100, 'success');
    expect(record).not.toHaveBeenCalled();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://example@example.invalid/1');
    vi.resetModules();
    const { recordQueueSnapshot } = await import('./sentry');
    recordQueueSnapshot(null, 'success');
    recordQueueSnapshot(100, 'success');
    expect(record).toHaveBeenCalledWith('dashboard.queue_snapshot.duration', 150, {
      unit: 'millisecond', attributes: { surface: 'dispatch', outcome: 'success' },
    });
    visibility.mockReturnValue('hidden');
    recordQueueSnapshot(100, 'failure');
    expect(record).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    record.mockImplementationOnce(() => { throw new Error('reporting unavailable'); });
    expect(() => recordQueueSnapshot(100, 'failure')).not.toThrow();
  } finally {
    visibility.mockRestore();
    now.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

describe('dashboard telemetry transport boundary', () => {
  const release = 'sharmeats-admin-web@' + 'a'.repeat(40);
  const origin = 'https://admin.sharmeats.online';

  it('keeps compiled code positions and drops event, URL and exception payloads', async () => {
    const { dashboardEvent } = await import('../../../../packages/dashboard-telemetry/privacy');
    const file = origin + '/_next/static/chunks/app/secret/page-0123456789abcdef.js?token=secret';
    const raw = {
      request: { url: origin + '/orders/secret' }, user: { email: 'secret@example.test' },
      breadcrumbs: [{ message: 'secret' }], extra: { order: 'secret' }, tags: { token: 'secret' },
      contexts: { trace: { data: { address: 'secret' } } }, transaction: '/orders/secret',
      exception: { values: [{ type: 'secret', value: 'secret', stacktrace: { frames: [
        { filename: file, lineno: 12, colno: 15, function: 'secret', vars: { address: 'secret' } },
        { filename: 'https://example.test/secret.js', lineno: 1 },
      ] } }] },
      debug_meta: { images: [{ code_file: file, type: 'sourcemap', debug_id: '12345678-abcd-1234-abcd-123456789012' }] },
    };
    const clean = dashboardEvent(raw, release, origin);
    expect(JSON.stringify(clean)).not.toContain('secret');
    expect(clean).toMatchObject({
      release, exception: { values: [{ type: 'Error', value: 'Operation failed', stacktrace: {
        frames: [{ filename: 'app:///chunks/0123456789abcdef.js', lineno: 12, colno: 15, in_app: true }],
      } }] }, debug_meta: { images: [{ code_file: 'app:///chunks/0123456789abcdef.js' }] },
    });
    expect(dashboardEvent({ message: 'secret' }, release, origin)).toBeNull();
    expect(dashboardEvent({ message: 'Dashboard release verification', level: 'info', tags: {
      release_check: 'deployment', other: 'secret',
    } }, release, origin)).toMatchObject({ message: 'Dashboard release verification', tags: { release_check: 'deployment' } });
  });

  it('restricts queue metrics to fixed attributes for the active dashboard', async () => {
    const { queueMetric } = await import('../../../../packages/dashboard-telemetry/privacy');
    const metric = { type: 'distribution', name: 'dashboard.queue_snapshot.duration', value: 50, unit: 'millisecond',
      attributes: { surface: 'dispatch', outcome: 'success', 'user.email': 'secret@example.test' } };
    expect(queueMetric(metric, 'dispatch', release)?.attributes).toEqual({
      surface: 'dispatch', outcome: 'success', 'sentry.release': release, 'sentry.environment': 'production',
    });
    expect(queueMetric(metric, 'merchant', release)).toBeNull();
    expect(queueMetric({ ...metric, name: 'secret' }, 'dispatch', release)).toBeNull();
  });
});
