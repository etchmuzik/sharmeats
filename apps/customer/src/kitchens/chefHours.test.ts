import { describe, expect, it } from 'vitest';
import type { ChefHours } from '../data/kitchens';
import { hoursDraft, parseHours } from './chefHours';

const closed: ChefHours = { revision: 0, weekly: [[], [], [], [], [], [], []], overrides: [] };

describe('chef hours in Cairo wall-clock minutes', () => {
  it('preserves a closed schedule, split overnight shifts, exact minutes, exceptions and revision', () => {
    const hours: ChefHours = {
      revision: 21,
      weekly: [[{ start: 0, end: 127 }], [], [], [], [], [], [{ start: 1235, end: 1440 }]],
      overrides: [{ date: '2028-02-26', windows: [] }, { date: '2028-02-29', windows: [{ start: 0, end: 1440 }] }],
    };
    const draft = hoursDraft(hours);
    expect(draft.weekly[6]).toEqual([{ start: '20:35', end: '24:00' }]);
    expect(draft.weekly[0]).toEqual([{ start: '00:00', end: '02:07' }]);
    expect(parseHours(draft)).toEqual({ ok: true, value: hours });
    expect(parseHours(hoursDraft(closed))).toEqual({ ok: true, value: closed });
  });

  it('accepts local digits, sorts intervals, and allows adjacent shifts', () => {
    const draft = hoursDraft(closed);
    draft.overrides.push({ date: '٢٠٢٨-٠٢-٢٩', windows: [
      { start: '۱۲:۳۰', end: '۱۴:۳۰' }, { start: '٠٩:٠٠', end: '١٢:٣٠' },
    ] });
    expect(parseHours(draft)).toEqual({ ok: true, value: { ...closed, overrides: [
      { date: '2028-02-29', windows: [{ start: 540, end: 750 }, { start: 750, end: 870 }] },
    ] } });
  });

  it.each([['', '17:00'], ['11:00', '11:00'], ['20:00', '01:30'], ['01:60', '08:00'],
    ['13:00', '24:01'], ['24:00', '24:00'], ['12:00', '1:2']])('rejects %s–%s', (start, end) => {
    const draft = hoursDraft(closed);
    draft.weekly[3].push({ start, end });
    expect(parseHours(draft)).toEqual({ ok: false, row: 3, error: 'hoursInvalidTimes' });
  });

  it('identifies overlapping and excessive shifts on a dated exception', () => {
    const draft = hoursDraft(closed);
    const windows = [{ start: '12:00', end: '15:00' }, { start: '11:00', end: '12:01' }];
    draft.overrides.push({ date: '2027-12-03', windows });
    expect(parseHours(draft)).toEqual({ ok: false, row: 7, error: 'hoursInvalidTimes' });
    draft.overrides[0].windows = Array.from({ length: 9 }, (_, i) => ({ start: i + ':00', end: i + ':30' }));
    expect(parseHours(draft).ok).toBe(false);
    draft.overrides[0].windows.pop();
    expect(parseHours(draft).ok).toBe(true);
  });

  it.each(['', '0000-01-01', '2027-02-29', '2027-04-31', '٢٠٢٧-٠١-٠٥'])('rejects invalid or duplicate date %s', date => {
    const draft = hoursDraft(closed);
    draft.overrides.push({ date: '2027-01-05', windows: [] }, { date, windows: [] });
    expect(parseHours(draft)).toEqual({ ok: false, row: 8, error: 'hoursInvalidDate' });
  });
});
