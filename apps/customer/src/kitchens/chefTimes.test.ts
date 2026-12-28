import { describe, expect, it } from 'vitest';
import { cairoLocalToIso } from '../data/kitchens/time';
import { chefSelection, chefSlots, chefTimeUnavailable, type TimeQuery } from './chefTimes';

const now = Date.parse('2026-01-01T00:00Z');

describe('Cairo chef availability', () => {
  it('uses future half hours and preserves an exact typed minute', () => {
    const extra = cairoLocalToIso('٢٠٢٦-٠١-٠١', '٢٣:٥٥');
    const slots = chefSlots('٢٠٢٦-٠١-٠١', extra, now);
    expect(slots[0]).toEqual({ time: '02:30', iso: '2026-01-01T00:30:00.000Z' });
    expect(slots.at(-1)?.iso).toBe('2026-01-01T21:55:00.000Z');
    expect(chefSlots('2026-01-02', null, now)).toHaveLength(48);
    expect(chefSlots('2026-01-01', extra, Date.parse('2026-01-01T21:50Z'))).toHaveLength(1);
  });

  it('omits invalid dates and nonexistent or ambiguous Cairo hours', () => {
    expect(chefSlots('2026-02-29', null, now)).toEqual([]);
    expect(chefSlots('2026-04-24', null, now)[0].time).toBe('01:00');
    expect(chefSlots('2026-10-29', null, now).at(-1)?.time).toBe('22:30');
  });

  const extra = cairoLocalToIso('2026-01-02', '18:15');
  const query: TimeQuery = { provider: 'a', hours: 1, slots: chefSlots('2026-01-02', extra, now) };
  const available = query.slots.map((_, i) => i === 0);
  const result = { query, available };
  const [first, second] = query.slots;

  it('blocks a taken suggestion and a taken manual time, including their submit path', () => {
    expect(chefSelection(query, result, first.iso, now).selected).toBe(first.iso);
    for (const iso of [second.iso, extra]) {
      expect(chefSelection(query, result, iso, now)).toMatchObject({ selected: null, taken: true });
    }
    expect(chefSelection(query, result, first.iso, Date.parse(first.iso)).selected).toBeNull();
  });

  it('rejects pending, failed, malformed or out-of-order responses on every input change', () => {
    for (const stale of [{ ...query }, { ...query, hours: 2 }, { ...query, provider: 'b' }]) {
      expect(chefSelection(stale, result, first.iso, now).selected).toBeNull();
    }
    for (const bad of [null, { query, available: null }, { query, available: [true] },
      { query, available: available.map(String) as unknown as boolean[] }]) {
      expect(chefSelection(query, bad, first.iso, now).selected).toBeNull();
    }
    expect(chefSelection(query, result, 'not-in-response', now).selected).toBeNull();
  });

  it('distinguishes a lost slot from a missing chef or network failure', () => {
    expect(chefTimeUnavailable({ message: 'CHEF_TIME_UNAVAILABLE' })).toBe(true);
    expect(chefTimeUnavailable(new Error('CHEF_UNAVAILABLE'))).toBe(false);
    expect(chefTimeUnavailable(new Error('network'))).toBe(false);
  });
});
