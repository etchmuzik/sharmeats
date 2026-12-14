import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Restaurant, SponsoredPlacement } from '../data/types';
import { discover } from './discovery';
import { effectiveIsOpen } from './openHours';
import { halfVisible, refreshClosedSponsor, splitSponsor, watchPlacement } from './sponsoredPlacement';

const venue = (id: string) => ({ id, isOpen: true, verticalId: 'food' } as Restaurant);
const placement = { id: 'booking', restaurantId: 'b', remainingSeconds: 90 };

describe('sponsored discovery', () => {
  it('keeps nearby ordering and hides distances on all cards for approximate locations', () => {
    const origin = { lat: 27.91, lng: 34.33 };
    const ranked = discover([
      { ...venue('far'), ...origin, lat: 27.95 },
      { ...venue('b'), ...origin, lat: 27.93 },
      { ...venue('near'), ...origin, lat: 27.911 },
    ], undefined, origin, true);

    const { sponsor, regular } = splitSponsor(ranked, placement);
    expect(sponsor?.restaurant).toMatchObject({ id: 'b', distanceMeters: 0 });
    expect(regular.map(r => [r.id, r.distanceMeters])).toEqual([['near', 0], ['far', 0]]);
  });

  it('rechecks a reopened kitchen once, even when Open now excluded it, without bypassing other filters', async () => {
    const catalog = [venue('a'), { ...venue('b'), isOpen: false }, venue('c')];
    const read = vi.fn().mockResolvedValue(venue('b'));
    expect(splitSponsor(catalog.filter(effectiveIsOpen), placement).sponsor).toBeNull();
    const fresh = await refreshClosedSponsor(catalog, placement, read);
    expect(fresh?.map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(catalog[1].isOpen).toBe(false);
    expect(splitSponsor(fresh!.filter(effectiveIsOpen), placement).sponsor?.id).toBe(placement.id);
    expect(splitSponsor(fresh!.filter(r => r.id === 'a'), placement).sponsor).toBeNull();
    expect(await refreshClosedSponsor(fresh!, placement, read)).toBeNull();
    expect(read).toHaveBeenCalledExactlyOnceWith('b');
  });

  it('preserves the original catalog for a missing, paused or unverified sponsor', async () => {
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ ...venue('b'), isOpen: false })
      .mockResolvedValueOnce({ ...venue('b'), availability: null });
    expect(await refreshClosedSponsor([venue('a')], placement, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    const catalog = [{ ...venue('b'), availability: null }];
    for (let i = 0; i < 3; i++) expect(await refreshClosedSponsor(catalog, placement, read)).toBeNull();
  });

  it('keeps result counts and ordering, with a single instance of the promoted card', () => {
    const results = [venue('a'), venue('b'), venue('c')];
    const { sponsor, regular } = splitSponsor(results, placement);
    expect(sponsor).toEqual({ id: 'booking', restaurant: results[1] });
    expect(regular.map(r => r.id)).toEqual(['a', 'c']);
    expect(results.map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(splitSponsor([venue('b')], placement).regular).toEqual([]);
    expect(splitSponsor(results, null).regular).toBe(results);
  });

  it.each([
    [venue('filtered-out')],
    [{ ...venue('b'), isOwnBrand: true }],
    [{ ...venue('b'), isOpen: false }],
    [{ ...venue('b'), availability: null }],
    [{ ...venue('b'), availability: { isOpen: false } }],
    [{ ...venue('b'), verticalId: 'pharmacy' }],
  ])('never inserts ineligible results (%j)', restaurant => {
    const results = [restaurant as Restaurant];
    expect(splitSponsor(results, placement)).toEqual({ sponsor: null, regular: results });
  });

  it('excludes both clipped edges and the floating tab controls when measuring a view', () => {
    expect(halfVisible(300, 100, 0, 449, 100)).toBe(false);
    expect(halfVisible(300, 100, 0, 450, 100)).toBe(true);
    expect(halfVisible(300, 100, 350, 450, 100)).toBe(true);
    expect(halfVisible(300, 100, 351, 450, 100)).toBe(false);
    expect(halfVisible(0, 0, 0, 450, 100)).toBe(false);
  });
});

describe('sponsored slot lifecycle', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('expires independently of a hung poll and ignores a response after leaving the tab', async () => {
    vi.useFakeTimers();
    const delayed = Promise.withResolvers<SponsoredPlacement>();
    const read = vi.fn().mockResolvedValueOnce(placement).mockReturnValue(delayed.promise);
    const publish = vi.fn();
    const stop = watchPlacement(read, publish);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(publish).toHaveBeenLastCalledWith(placement);
    await vi.advanceTimersByTimeAsync(1);
    expect(publish).toHaveBeenLastCalledWith(null);
    stop();
    delayed.resolve(placement);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('ignores a slow, superseded response and hides a cancelled slot or an unavailable backend', async () => {
    vi.useFakeTimers();
    const delayed = Promise.withResolvers<SponsoredPlacement>();
    const read = vi.fn().mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(placement)
      .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
    const publish = vi.fn();
    const stop = watchPlacement(read, publish);
    await vi.advanceTimersByTimeAsync(60_000);
    delayed.resolve({ ...placement, id: 'stale' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(publish.mock.calls).toEqual([[placement], [null], [null]]);
    stop();
  });

  it('does not show a placement that expired during the request', async () => {
    vi.useFakeTimers();
    const delayed = Promise.withResolvers<SponsoredPlacement>();
    const publish = vi.fn();
    const stop = watchPlacement(() => delayed.promise, publish);
    await vi.advanceTimersByTimeAsync(2000);
    delayed.resolve({ ...placement, remainingSeconds: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish.mock.calls).toEqual([[null]]);
    stop();
  });
});
