import { describe, expect, it } from 'vitest';
import { cairoDay, reportingWindow, rate } from './deliveryOperations';

describe('delivery reporting in Cairo', () => {
  it.each([
    ['2026-01-01', '2025-12-31T22:00:00.000Z', '2026-01-01T22:00:00.000Z'],
    ['2026-04-24', '2026-04-23T22:00:00.000Z', '2026-04-24T21:00:00.000Z'],
    ['2026-10-29', '2026-10-28T21:00:00.000Z', '2026-10-29T22:00:00.000Z'],
  ])('includes every instant of %s', (day, start, end) => {
    expect(reportingWindow(day, day, 'hour')).toEqual({ start, end });
    expect(cairoDay(new Date(Date.parse(end) - 1))).toBe(day);
  });
  it('rejects invalid or reversed dates and oversized hourly queries', () => {
    expect(reportingWindow('2026-02-30', '2026-03-01', 'day')).toBeNull();
    expect(reportingWindow('2026-03-02', '2026-03-01', 'day')).toBeNull();
    expect(reportingWindow('2026-01-01', '2026-02-01', 'hour')).toBeNull();
  });
  it('shows the underlying counts even when the rate is undefined', () => {
    expect(rate(1, 3)).toBe('33.3% (1/3)');
    expect(rate(0, 0)).toBe('— (0/0)');
  });
});
