import { expect, it } from 'vitest';
import { kitchenTime } from './kitchenTime';

it('shows the next Cairo service date at the end of a UTC month in both kitchen languages', () => {
  const at = '2026-11-30T22:30:00Z';
  expect(kitchenTime(at, 'en', true)).toMatch(/Tue.*1 Dec.*00:30/);
  const arabic = kitchenTime(at, 'ar', true);
  expect(arabic).toContain('ديسمبر');
  expect(arabic).toContain('٣٠');
  expect(arabic).toContain('١');
  expect(kitchenTime('bad-date', 'en')).toBe('—');
});
