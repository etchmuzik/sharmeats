import { describe, expect, it } from 'vitest';
import { type AdminMenuFile, dishRows, groupMenuFiles, readingLines } from './menuDraft';
import { parseQuickMenu } from './quickMenu';

describe('dishRows', () => {
  it('makes one import row per priced line', () => {
    const { rows, problems } = dishRows(parseQuickMenu('Grills:\nKofta 120\nطعمية ٢٠'));
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { section_name: 'Grills', item_name: 'Kofta', description: '', price_egp: 120, image: '', flags: [], is_available: true },
      { section_name: 'Grills', item_name: 'طعمية', description: '', price_egp: 20, image: '', flags: [], is_available: true },
    ]);
  });
  it('names a dish that is there twice or priced past the limit', () => {
    const { problems } = dishRows(parseQuickMenu('Grills:\nKofta 120\nkofta 130\nWhole lamb 12000\nDrinks:\nKofta 10'));
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('twice');
    expect(problems[1]).toContain('12000');
  });
});

describe('groupMenuFiles', () => {
  const file = (over: Partial<AdminMenuFile>): AdminMenuFile => ({
    id: 'f', restaurant_id: 'r1', restaurant_name: 'One', visible: false, stage: 'submitted', sender: 'u1', file_name: 'a.jpg', kind: 'photo',
    storage_path: 'p', bytes: 1, created_at: '2026-12-30T10:00:00Z', used_at: null, ...over,
  });
  it('puts untouched menus first and keeps people without a restaurant apart', () => {
    const groups = groupMenuFiles([
      file({ id: '1', restaurant_id: 'done', restaurant_name: 'Done', used_at: 'x', created_at: '2026-12-01T00:00:00Z' }),
      file({ id: '2' }), file({ id: '3', used_at: 'x' }),
      file({ id: '4', restaurant_id: null, restaurant_name: null, stage: 'not_applied', sender: 'u2', created_at: '2026-12-29T00:00:00Z' }),
      file({ id: '5', restaurant_id: null, restaurant_name: null, stage: 'not_applied', sender: 'u3', created_at: '2026-12-31T00:00:00Z' }),
    ]);
    expect(groups.map(group => [group.name, group.files.length, group.waiting])).toEqual([
      ['Someone still signing up', 1, 1], ['One', 2, 1], ['Someone still signing up', 1, 1], ['Done', 1, 0],
    ]);
  });
});

describe('readingLines', () => {
  const dish = (name: string, prices: [string, number | null, boolean][], nameSure = true) => ({ name, description: '', nameSure, area: { left: 0, top: 0, right: 1, bottom: 1 }, picture: null, prices: prices.map(([label, value, sure]) => ({ label, value, sure })) });
  it('gives lines the draft box understands, with every unsure price left out', () => {
    const { lines, unsure } = readingLines([{ name: 'Pizza :', dishes: [dish('Margherita', [['S', 120, true], ['L', 200, true]]), dish('Tuna', [['', 24, false]]), dish('شاي', [['', null, false]])] }]);
    expect(lines).toBe('Pizza:\nMargherita (S) 120\nMargherita (L) 200\nTuna ?\nشاي ?');
    expect(unsure.map(d => d.name)).toEqual(['Tuna', 'شاي']);
    expect(dishRows(parseQuickMenu(lines)).rows.map(row => [row.item_name, row.price_egp])).toEqual([['Margherita (S)', 120], ['Margherita (L)', 200]]);
  });
  it('gives nothing when no dish was found', () => { expect(readingLines([{ name: 'Pizza', dishes: [] }]).lines).toBe(''); });
});
