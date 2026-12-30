import { describe, expect, it } from 'vitest';
import { verticalsRepo } from './verticals';

describe('verticalsRepo (mock backend)', () => {
  it('shows food and groceries while keeping pharmacy private', async () => {
    const out = await verticalsRepo.list();
    expect(out.map((v) => v.id)).toEqual(['food', 'grocery']);
  });
});
