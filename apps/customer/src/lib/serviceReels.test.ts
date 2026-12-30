import { describe, expect, it } from 'vitest';
import { homeServices } from './homeServices';
import { playlists, reelAt, reelDestination } from './serviceReels';

describe('Service reel playlists', () => {
  it('orders all eight branded films before the original grocery outro', () => {
    expect(playlists.grocery).toEqual(['match-night', 'ice-cold', 'breakfast', 'fruit-break', 'market-run', 'grocery']);
    expect(playlists.pharmacy).toEqual(['beach-bag', 'after-swim', 'travel-essentials']);
    expect(new Set(Object.values(playlists).flat()).size).toBe(13);
  });

  it('wraps in both directions and keeps single-film players on the same clip', () => {
    expect(reelAt('pharmacy', -1).id).toBe('travel-essentials');
    expect(reelAt('pharmacy', 3).id).toBe('beach-bag');
    expect(reelAt('grocery', 6).id).toBe('match-night');
    for (const channel of ['tour', 'meals', 'food', 'chef'] as const) {
      expect(reelAt(channel, 1)).toMatchObject({ id: channel, position: 0, count: 1 });
    }
  });

  it('only offers navigation to a service already on the current shelf', () => {
    expect(reelDestination('tour', homeServices([]))).toBeNull();
    expect(reelDestination('grocery', homeServices([]))).toBe('grocery');
    expect(reelDestination('pharmacy', homeServices([]))).toBeNull();
    const pilot = homeServices([{ id: 'pharmacy', nameEn: 'Pharmacy', nameAr: 'صيدلية' }]);
    expect(reelDestination('pharmacy', pilot)).toBe('pharmacy');
    expect(reelDestination('pharmacy', [])).toBeNull();
  });
});
