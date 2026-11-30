export interface ServicePeriod {
  weekday: number;
  opens_at: string;
  closes_at: string;
}

export interface ServiceSettings {
  restaurant_id: string;
  timezone: 'Africa/Cairo';
  weekly_hours: ServicePeriod[] | null;
  paused_until: string | null;
  revision: number;
}

export type Availability = {
  restaurant_id: string;
  is_open: boolean;
  reason: 'open' | 'manual_closed' | 'paused' | 'outside_hours';
  next_open_at: string | null;
};

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const dayMinutes = 24 * 60;
const weekMinutes = 7 * dayMinutes;

export function invalidPeriods(hours: ServicePeriod[] | null): 'time' | 'overlap' | 'limit' | null {
  if (hours && hours.length > 56) return 'limit';
  const intervals: [number, number][] = [];
  for (const period of hours ?? []) {
    if (!Number.isInteger(period.weekday) || period.weekday < 0 || period.weekday > 6 ||
      !clock.test(period.opens_at) || !(clock.test(period.closes_at) || period.closes_at === '24:00') ||
      period.opens_at === period.closes_at) return 'time';
    const start = minutes(period.opens_at);
    const close = minutes(period.closes_at);
    const from = period.weekday * dayMinutes + start;
    const to = period.weekday * dayMinutes + close + (close < start ? dayMinutes : 0);
    intervals.push([from, Math.min(to, weekMinutes)]);
    if (to > weekMinutes) intervals.push([0, to - weekMinutes]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  return intervals.some(([from], i) => i > 0 && from < intervals[i - 1][1]) ? 'overlap' : null;
}

export function sameHours(a: ServicePeriod[] | null, b: ServicePeriod[] | null): boolean {
  if (a === null || b === null) return a === b;
  const key = (p: ServicePeriod) => [p.weekday, p.opens_at, p.closes_at].join('/');
  return JSON.stringify(a.map(key).sort()) === JSON.stringify(b.map(key).sort());
}

export function readSettings(value: unknown, restaurantId: string): ServiceSettings {
  if (!value || typeof value !== 'object') throw new Error('Invalid service settings');
  const data = value as ServiceSettings;
  if (data.restaurant_id !== restaurantId || data.timezone !== 'Africa/Cairo' ||
    !Number.isInteger(data.revision) || data.revision < 0 ||
    (data.paused_until !== null && !Number.isFinite(Date.parse(data.paused_until))) ||
    (data.weekly_hours !== null && (!Array.isArray(data.weekly_hours) || data.weekly_hours.some(p => !p) || invalidPeriods(data.weekly_hours)))) {
    throw new Error('Invalid service settings');
  }
  return data;
}

export function sameSettings(actual: ServiceSettings, hours: ServicePeriod[] | null, until: string | null): boolean {
  const activeUntil = (date: string | null) => date === null ? null : Date.parse(date);
  return sameHours(actual.weekly_hours, hours) && activeUntil(actual.paused_until) === activeUntil(until);
}
