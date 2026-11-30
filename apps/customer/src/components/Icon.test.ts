import { describe, it, expect, vi } from 'vitest';
import { Image } from 'react-native';
import bag from '../../assets/delivery-objects/bag.png';
import receipt from '../../assets/delivery-objects/receipt.png';
import pin from '../../assets/delivery-objects/pin.png';
import coffeeCup from '../../assets/delivery-objects/coffeeCup.png';
import cloche from '../../assets/delivery-objects/cloche.png';
import hotel from '../../assets/delivery-objects/hotel.png';
import route from '../../assets/delivery-objects/route.png';
import scooter from '../../assets/delivery-objects/scooter.png';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { MAIN_TABS } from '../navigation/mainNavigation';

vi.mock('react-native', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', MaterialCommunityIcons: 'MaterialCommunityIcons' }));
vi.mock('../themeProvider', () => ({ useThemeColors: () => ({ ink: '#000' }) }));

import { Icon, resolveGlyph } from './Icon';

describe('resolveGlyph — active weight swap', () => {
  it('returns outline variant when inactive', () => {
    expect(resolveGlyph('search', false)).toBe('search-outline');
  });
  it('returns filled variant when active for a tab icon', () => {
    expect(resolveGlyph('search', true)).toBe('search');
  });
  it('falls back to default glyph when no filled variant exists', () => {
    expect(resolveGlyph('close', true)).toBe('close');
  });
});

describe('navigation symbols', () => {
  it.each([
    ['home', 'home'], ['browse', 'search'], ['cart', 'bag-handle'],
    ['orders', 'receipt'], ['profile', 'person'],
  ] as const)('renders outline and filled Ionicons for the %s tab', (key, glyph) => {
    const tab = MAIN_TABS.find(entry => entry.key === key)!;
    for (const active of [false, true]) {
      const icon = Icon({ name: tab.icon, color: '#28513b', active, size: 25 });
      expect(icon.type).toBe(Ionicons);
      expect(icon.props).toMatchObject({
        name: active ? glyph : `${glyph}-outline`, color: '#28513b', size: 25,
        accessible: false, 'aria-hidden': true,
      });
    }
  });
});

describe('delivery symbols and artwork', () => {
  it.each([
    ['cart', bag, 'bag-handle-outline'], ['orderReceipt', receipt, 'receipt-outline'],
    ['location', pin, 'location-outline'], ['coffeeCup', coffeeCup, 'cafe-outline'],
    ['mealReady', cloche, 'restaurant-outline'], ['hotel', hotel, 'bed-outline'],
    ['deliveryRoute', route, 'map-outline'], ['scooter', scooter, 'moped-outline'],
  ] as const)('uses a compact %s symbol and the original large artwork', (name, source, glyph) => {
    const compact = Icon({ name, size: 24, color: '#356' });
    expect(compact.type).toBe(name === 'scooter' ? MaterialCommunityIcons : Ionicons);
    expect(compact.props).toMatchObject({ name: glyph, size: 24, color: '#356', 'aria-hidden': true });

    const image = Icon({ name, size: 30 });
    expect(image.type).toBe(Image);
    expect(image.props).toMatchObject({
      source, resizeMode: 'contain', style: { width: 30, height: 30 },
      accessible: false, accessibilityElementsHidden: true, 'aria-hidden': true,
    });
    expect(image.props.style).not.toHaveProperty('tintColor');
  });

  it('lets illustration thumbnails and large navigation labels choose their treatment', () => {
    expect(Icon({ name: 'coffeeCup', size: 18, appearance: 'artwork' }).props.source).toBe(coffeeCup);
    expect(Icon({ name: 'cart', size: 34, appearance: 'symbol', active: true }).props.name).toBe('bag-handle');
  });

  it('keeps the motorbike, scooter and bicycle distinct', () => {
    expect(Icon({ name: 'motorbike' }).props.name).toBe('motorbike');
    expect(Icon({ name: 'scooter' }).props.name).toBe('moped-outline');
    expect(Icon({ name: 'bicycle' }).props.name).toBe('bicycle-outline');
  });

  it.each(['symbol', 'artwork'] as const)('announces the label for a standalone %s', appearance => {
    expect(Icon({ name: 'location', appearance, accessibilityLabel: 'Delivery location' }).props).toMatchObject({
      accessible: true, accessibilityRole: 'image', accessibilityLabel: 'Delivery location', 'aria-hidden': false,
    });
  });
});
