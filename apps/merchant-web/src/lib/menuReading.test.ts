import type { FoundSection } from '@sharmeats/menu-read';
import { beforeEach, expect, it } from 'vitest';
import { addFound, changeDish, confirmedDishes, countDishes, loadMenuDraft, priceOf, problemsOf, saveMenuDraft } from './menuReading';

let made = 0;
const id = () => `id${++made}`;
beforeEach(() => { made = 0; localStorage.clear(); });
const area = { left: 0, top: 0, right: 1, bottom: 1 };
const dish = (name: string, prices: [string, number | null, boolean][], nameSure = true) => ({ name, description: '', nameSure, area, picture: 'data:image/jpeg;base64,AA', prices: prices.map(([label, value, sure]) => ({ label, value, sure })) });
const found = (name: string, ...dishes: ReturnType<typeof dish>[]): FoundSection => ({ name, dishes });

it('holds back a menu until every doubt is settled', () => {
  let { draft } = addFound(null, 'f1', [found('Grills', dish('Kofta', [['', 215, true]]), dish('Chops', [['', null, false]]), dish('Tawook', [['', 24, false]]), dish('K?fta', [['', 90, true]], false))], id);
  const [, chops, tawook, blurred] = draft.sections[0].dishes.map(d => d.id);
  expect([...problemsOf(draft)]).toEqual([[chops, 'price'], [tawook, 'check'], [blurred, 'check']]);
  draft = changeDish(draft, chops, d => ({ ...d, prices: [{ label: '', value: '٤٦٠', check: false }] }));
  draft = changeDish(draft, tawook, d => ({ ...d, prices: [{ label: '', value: '240', check: false }] }));
  draft = changeDish(draft, blurred, () => null);
  expect(problemsOf(draft).size).toBe(0);
  expect(confirmedDishes(draft, 'Menu').map(d => [d.section, d.name, d.price])).toEqual([['Grills', 'Kofta', 215], ['Grills', 'Chops', 460], ['Grills', 'Tawook', 240]]);
});

it('catches repeats, nameless sizes and sizes too far apart', () => {
  const { draft } = addFound(null, 'f1', [found('', dish('Tea', [['', 20, true]]), dish(' tea ', [['', 25, true]]), dish('Pizza', [['S', 100, true], ['', 150, true]]), dish('Fish', [['S', 100, true], ['L', 2200, true]]), dish('Soup', [['S', 50, true], ['L', 80, true]]))], id);
  expect([...problemsOf(draft).values()]).toEqual(['twice', 'size', 'step']);
  expect(confirmedDishes(draft, 'القائمة').at(-1)).toEqual({ section: 'القائمة', name: 'Soup', description: '', price: 50, sizes: [{ name: 'S', price: 50 }, { name: 'L', price: 80 }] });
});

it('goes on with a section over the page and keeps pictures out of storage', () => {
  const one = addFound(null, 'f1', [found('Grills', dish('Kofta', [['', 215, true]]))], id);
  const two = addFound(one.draft, 'f2', [found('grills', dish('Chops', [['', 460, true]])), found('Drinks', dish('Tea', [['', 20, true]]))], id);
  expect(two.draft.sections.map(s => [s.name, s.dishes.length])).toEqual([['Grills', 2], ['Drinks', 1]]);
  expect(two.draft.files).toEqual(['f1', 'f2']);
  expect(two.draft.request).toBe(one.draft.request);
  expect(countDishes(two.draft)).toBe(3);
  expect(Object.keys(two.pictures)).toHaveLength(2);
  expect(saveMenuDraft(localStorage, 'r1', two.draft)).toBe(true);
  expect(localStorage.getItem('sharmeats.menu-reading.r1')).not.toContain('data:image');
  expect(loadMenuDraft(localStorage, 'r1')).toEqual(two.draft);
  expect(loadMenuDraft(localStorage, 'r2')).toBeNull();
  localStorage.setItem('sharmeats.menu-reading.r1', '{"request":1}');
  expect(loadMenuDraft(localStorage, 'r1')).toBeNull();
});

it('leaves a file that gave nothing to the team', () => {
  const empty = addFound(null, 'f1', [], id);
  expect(empty.draft.files).toEqual([]);
  const next = addFound(empty.draft, 'f2', [found('', dish('Tea', [['', 20, true]]))], id);
  expect(next.draft.files).toEqual(['f2']);
  expect(next.draft.request).toBe(empty.draft.request);
});

it('takes whole pounds only', () => {
  expect(['20', ' ٢٠ ', '0', '20.5', '10001', '', 'abc'].map(priceOf)).toEqual([20, 20, null, null, null, null, null]);
});
