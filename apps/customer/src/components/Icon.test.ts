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
import { MaterialCommunityIcons } from '@expo/vector-icons';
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

describe('delivery artwork', () => {
  it.each([
    ['cart', bag],
    ['orders', receipt],
  ] as const)('uses the original artwork in both states of the %s tab', (key, source) => {
    const tab = MAIN_TABS.find(entry => entry.key === key)!;
    for (const active of [false, true]) {
      const image = Icon({ name: tab.icon, color: '#fff', active, size: 25 });
      expect(image.type).toBe(Image);
      expect(image.props).toMatchObject({
        source, resizeMode: 'contain', style: { width: 25, height: 25 },
        accessible: false, accessibilityElementsHidden: true,
      });
      expect(image.props.style).not.toHaveProperty('tintColor');
    }
  });

  it.each([
    ['cart', bag], ['orderReceipt', receipt], ['location', pin], ['coffeeCup', coffeeCup],
    ['mealReady', cloche], ['hotel', hotel], ['deliveryRoute', route], ['scooter', scooter],
  ] as const)('renders the %s pin artwork without duplicating its adjacent label', (name, source) => {
    const icon = Icon({ name });
    expect(icon.type).toBe(Image);
    expect(icon.props).toMatchObject({ source, accessible: false, accessibilityElementsHidden: true, 'aria-hidden': true });
  });

  it('uses distinct vehicle and toggle symbols', () => {
    const motorbike = Icon({ name: 'motorbike' });
    expect(motorbike.type).toBe(MaterialCommunityIcons);
    expect(motorbike.props.name).toBe('motorbike');
    expect(resolveGlyph('checkbox', false)).toBe('square-outline');
    expect(resolveGlyph('checkbox', true)).toBe('checkbox');
  });

  it('announces a labeled destination marker', () => {
    expect(Icon({ name: 'location', accessibilityLabel: 'Delivery location' }).props).toMatchObject({
      source: pin, accessible: true, accessibilityRole: 'image', accessibilityLabel: 'Delivery location',
    });
  });

  it('keeps the payment slip and bicycle distinct from order and scooter artwork', () => {
    expect(resolveGlyph('receipt', false)).toBe('receipt-outline');
    expect(resolveGlyph('bicycle', false)).toBe('bicycle-outline');
  });
});
