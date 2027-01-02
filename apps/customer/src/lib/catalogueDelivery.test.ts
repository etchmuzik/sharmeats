import { expect, it, vi } from 'vitest';
import type { Restaurant, Vertical } from '../data/types';
import { deliveryCandidates } from './catalogueDelivery';
import { storefronts, type Storefront } from './ownedStorefronts';

const visible = async () => [{ id: 'food' }, { id: 'pharmacy' }, { id: 'grocery' }] as Vertical[];
const branch = (brand: Storefront, zone = 'nabq') => ({
  isOwnBrand: true, verticalId: storefronts[brand].vertical, zone, isOpen: true,
  id: 'private-' + brand + zone, slug: 'sharm-eats-' + brand + '-' + zone,
}) as Restaurant;

it('never looks up hidden services and ignores branches outside the visible vertical', async () => {
  const list = vi.fn(async () => [branch('pharmacy')]);
  const signal = new AbortController().signal;
  expect(await deliveryCandidates(async () => [], list, signal)).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect(await deliveryCandidates(async () => [{ id: 'grocery' }] as Vertical[], list, signal)).toEqual([]);
  expect(list.mock.calls).toEqual([['grocery']]);
});

it('offers a check once per eligible brand, with no branch IDs or independent shop fallback', async () => {
  const rows = [branch('market'), branch('market', 'naama'), { ...branch('groceries'), isOwnBrand: false },
    { ...branch('groceries'), isOpen: false }, { ...branch('pharmacy'), availability: null }];
  expect(await deliveryCandidates(visible, async () => rows, new AbortController().signal)).toEqual(['market']);
});

it('checks only the requested store, including Grocery for a Bakery shortcut', async () => {
  const list = vi.fn(async () => [branch('market'), branch('groceries')]);
  expect(await deliveryCandidates(visible, list, new AbortController().signal, 'groceries')).toEqual(['groceries']);
  expect(list.mock.calls).toEqual([['grocery']]);
});

it('discards stale reads on navigation or account change, including during the shop lookup', async () => {
  const request = new AbortController();
  const list = vi.fn(async () => { request.abort(); return [branch('market')]; });
  expect(await deliveryCandidates(visible, list, request.signal, 'market')).toEqual([]);
  expect(await deliveryCandidates(visible, list, request.signal)).toEqual([]);
  expect(list).toHaveBeenCalledTimes(1);
});
