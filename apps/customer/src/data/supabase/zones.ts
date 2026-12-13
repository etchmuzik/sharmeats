import type { AreaCenter } from '../../lib/deliveryArea';
import { getSupabase } from './client';
import { parseGeoPoint } from './mappers';

export const zonesRepoSupabase = {
  // Fetch public centers, never a query containing the device position.
  async centers(): Promise<AreaCenter[]> {
    const { data, error } = await getSupabase().from('zones').select('id, centroid').eq('is_active', true);
    if (error) throw error;
    return (data ?? []).flatMap(row => {
      const point = parseGeoPoint(row.centroid);
      return point ? [{ id: row.id, ...point }] : [];
    });
  },
};
