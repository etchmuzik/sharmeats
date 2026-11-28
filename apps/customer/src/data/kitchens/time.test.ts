import { describe, expect, it } from 'vitest';
import { cairoLocalToIso } from './time';

describe('booking times in Sharm el-Sheikh', () => {
  it('uses Cairo local time for a guest in any device timezone', () => {
    expect(cairoLocalToIso('2026-11-29', '19:30')).toBe('2026-11-29T17:30:00.000Z');
    expect(cairoLocalToIso('٢٠٢٦-٠٧-٠١', '١٩:٣٠')).toBe('2026-07-01T16:30:00.000Z');
  });

  it('rejects impossible dates and clock times', () => {
    expect(cairoLocalToIso('2026-02-30', '12:00')).toBeNull();
    expect(cairoLocalToIso('2026-02-25', '24:00')).toBeNull();
    expect(cairoLocalToIso('2026-02-25', '12:60')).toBeNull();
  });

  it('rejects the skipped and repeated hours at Cairo daylight-saving transitions', () => {
    expect(cairoLocalToIso('2026-04-24', '00:30')).toBeNull();
    expect(cairoLocalToIso('2026-10-29', '23:30')).toBeNull();
  });
});
