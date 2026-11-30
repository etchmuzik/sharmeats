import { expect, it } from 'vitest';
import { invalidPeriods, readSettings, sameHours, sameSettings, type ServicePeriod } from './serviceHours';

const period = (weekday: number, opens_at: string, closes_at: string): ServicePeriod => ({ weekday, opens_at, closes_at });

it('detects overlaps across midnight and the Saturday to Sunday boundary, and permits adjacent periods', () => {
  const overnight = period(6, '22:00', '02:00');
  expect(invalidPeriods([overnight, period(0, '01:59', '04:00')])).toBe('overlap');
  expect(invalidPeriods([overnight, period(0, '02:00', '04:00')])).toBeNull();
  expect(invalidPeriods([period(4, '08:00', '12:00'), period(4, '12:00', '24:00')])).toBeNull();
  expect(invalidPeriods([period(0, '00:00', '24:00')])).toBeNull();
  expect(invalidPeriods(Array(57).fill(overnight))).toBe('limit');
  for (const bad of [period(0, '', '12:30'), period(0, '14:00', '14:00'), period(7, '09:00', '10:00')]) {
    expect(invalidPeriods([bad])).toBe('time');
  }
});

it('distinguishes closed all week from manual service and validates the identity and clock on readback', () => {
  const settings = { restaurant_id: 'coral', revision: 4, weekly_hours: null, paused_until: '2030-01-01T08:00:00Z', timezone: 'Africa/Cairo' };
  const actual = readSettings(settings, 'coral');
  expect(sameHours(null, [])).toBe(false);
  expect(sameSettings(actual, null, '2030-01-01T10:00:00+02:00')).toBe(true);
  expect(() => readSettings(settings, 'other')).toThrow();
  expect(() => readSettings({ ...settings, paused_until: 'unknown' }, 'coral')).toThrow();
});
