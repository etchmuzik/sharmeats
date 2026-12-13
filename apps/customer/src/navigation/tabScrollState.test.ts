import { expect, it } from 'vitest';
import { initialTabs, scrollTabs, tabClearance } from './tabScrollState';

const scroll = (points: number[], range = 500) =>
  points.reduce((state, y) => scrollTabs(state, y, range), initialTabs);

it('waits for an intentional scroll, then restores labels early on reverse', () => {
  expect(scroll([0, 24, 79]).compact).toBe(false);
  expect(scroll([34, 82, 145, 133, 140]).compact).toBe(true);
  expect(scroll([95, 210, 205, 190]).compact).toBe(false);
  expect(scroll([95, 210, 190, 205, 192, 214]).compact).toBe(false);
  expect(scroll([95, 210, 190, 241]).compact).toBe(true);
});

it('does not collapse on the first upward swipe after leaving search partway down a list', () => {
  const resumed = scrollTabs(null, 235, 500);
  expect(resumed.compact).toBe(false);
  const up = scrollTabs(resumed, 186, 500);
  expect(up.compact).toBe(false);
  expect(scrollTabs(up, 225, 500).compact).toBe(false);
  expect(scrollTabs(up, 242, 500).compact).toBe(true);
});

it('ignores bounce and short content, restoring a full bar on reset or refresh', () => {
  expect(scroll([150, 560, 500]).compact).toBe(true);
  expect(scroll([125, 210, -12]).compact).toBe(false);
  expect(scroll([100, 180], 84)).toEqual(initialTabs);
  expect(scrollTabs(scroll([150]), 0, 0)).toEqual(initialTabs);
  expect(scroll([Number.NaN])).toEqual(initialTabs);
});

it('reserves measured tabs, the indicator inset, active order and both gaps', () => {
  expect(tabClearance(34, 62, 0)).toBe(108);
  expect(tabClearance(0, 62, 0)).toBe(88);
  expect(tabClearance(34, 82, 86)).toBe(224);
});
