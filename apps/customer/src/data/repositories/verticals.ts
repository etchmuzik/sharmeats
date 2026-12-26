import { PUBLIC_VERTICALS } from '../mock/restaurants';
import type { Vertical } from '../types';

export const verticalsRepo = {
  async list(): Promise<Vertical[]> {
    return PUBLIC_VERTICALS.map(v => ({ ...v }));
  },
};
