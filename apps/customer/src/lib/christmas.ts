// Cairo is UTC+02 at both boundaries. Keep this campaign scoped to one season.
export const startsAt = Date.parse('2026-12-13T00:00:00+02:00');
export const endsAt = Date.parse('2027-01-08T00:00:00+02:00');

export function isChristmas(now: number) {
  return now >= startsAt && now < endsAt;
}
