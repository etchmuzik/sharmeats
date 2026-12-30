import { describe, expect, it } from 'vitest';
import { cairoToday, calendarColumns, normalizedDate, shiftMonth, weeksForMonth } from './calendar';

describe('kitchen date selection', () => {
  it.each([[216, 1], [240, 1], [300, 2], [310, 1], [500, 1.5]])(
    'keeps 44-point targets and every date at width %i and scale %f', (width, scale) => {
      const columns = calendarColumns(width, scale);
      expect(width / columns).toBeGreaterThanOrEqual(44);
      const rows = weeksForMonth('2026-12', columns);
      expect(rows.every(row => row.length === columns)).toBe(true);
      expect(rows.flat().filter(Boolean)).toEqual(weeksForMonth('2026-12').flat().filter(Boolean));
    },
  );
  it('uses the Cairo date across UTC midnight in winter and summer', () => {
    expect(cairoToday(new Date('2026-11-28T22:15:00Z'))).toBe('2026-11-29');
    expect(cairoToday(new Date('2026-07-05T21:15:00Z'))).toBe('2026-07-06');
  });
  it('accepts real ISO dates entered with Egyptian Arabic digits', () => {
    expect(normalizedDate('٢٠٢٨-٠٢-٢٩')).toBe('2028-02-29');
    expect(normalizedDate('2027-02-29')).toBeNull();
    expect(normalizedDate('2026-11-31')).toBeNull();
    expect(normalizedDate('2026-1')).toBeNull();
  });
  it('moves across year boundaries in both directions', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
  });
  it('includes every real day once, in seven-day weeks starting on Saturday', () => {
    const weeks = weeksForMonth('2028-02');
    expect(weeks.every(week => week.length === 7)).toBe(true);
    expect(weeks[0]).toEqual([null, null, null, '2028-02-01', '2028-02-02', '2028-02-03', '2028-02-04']);
    const all = weeks.flat().filter(Boolean);
    expect(all).toHaveLength(29);
    expect(new Set(all).size).toBe(29);
    expect(all.at(-1)).toBe('2028-02-29');
  });
});
