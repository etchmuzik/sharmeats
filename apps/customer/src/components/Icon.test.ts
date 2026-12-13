import { describe, it, expect, vi } from 'vitest';
import { Image } from 'react-native';
import { symbols, selectedSymbols } from '../../../../packages/mobile-icons/symbols';
import { MAIN_TABS } from '../navigation/mainNavigation';
import { orderStatusIcon } from '../lib/orderStatusIcon';
import { Icon, type IconName } from './Icon';

vi.mock('react-native', () => ({ Image: 'Image' }));
vi.mock('../themeProvider', () => ({ useThemeColors: () => ({ ink: '#000' }) }));

describe('navigation artwork', () => {
  it.each(MAIN_TABS)('keeps the $key miniature in full color at 24 points', tab => {
    const icon = Icon({ name: tab.icon, size: 24, appearance: 'artwork' });
    expect(icon.props.source).toContain('/artwork/' + tab.icon + '.png');
    expect(icon.props.tintColor).toBeUndefined();
    expect(icon.props).toMatchObject({
      accessible: false, 'aria-hidden': true, style: { width: 24, height: 24 },
    });
  });
});

describe('rounded symbols', () => {
  it.each(MAIN_TABS)('retains a tintable $key symbol for compact controls', tab => {
    const name = tab.icon as keyof typeof selectedSymbols;
    for (const active of [false, true]) {
      const icon = Icon({ name, color: '#28513b', active, size: 34, appearance: 'symbol' });
      expect(icon.type).toBe(Image);
      expect(icon.props).toMatchObject({
        source: active ? selectedSymbols[name] : symbols[name],
        tintColor: '#28513b', style: { width: 34, height: 34 },
        accessible: false, 'aria-hidden': true,
      });
    }
    expect(selectedSymbols[name]).not.toEqual(symbols[name]);
  });

  it('falls back to the default symbol when there is no selected variant', () => {
    expect(Icon({ name: 'close', active: true }).props).toMatchObject({ source: symbols.close, tintColor: '#000' });
  });

  it('distinguishes delivery instructions, sign out and vehicle types', () => {
    const names: IconName[] = ['door', 'signout', 'hotel', 'motorbike', 'scooter', 'bicycle'];
    expect(new Set(names.map(name => Icon({ name }).props.source)).size).toBe(names.length);
  });

  it('preserves the meaning of a generic success check and interactive rating stars', () => {
    expect(Icon({ name: 'check', size: 34 }).props.source).toBe(symbols.check);
    expect(Icon({ name: 'rating', size: 36 }).props.source).toBe(symbols.rating);
    expect(Icon({ name: 'rating', active: true, size: 36 }).props.source).toBe(selectedSymbols.rating);
  });
});

describe('delivery and reward artwork', () => {
  it.each([
    ['cart', 'cart'], ['orderReceipt', 'orderReceipt'], ['location', 'location'],
    ['coffeeCup', 'cafe'], ['mealReady', 'mealReady'], ['hotel', 'hotel'],
    ['deliveryRoute', 'deliveryRoute'], ['scooter', 'scooter'], ['gift', 'gift'],
    ['creditBalance', 'creditBalance'], ['star', 'star'], ['promo', 'promo'],
  ] as const)('uses a compact %s mask and a full-color illustration', (name, asset) => {
    const compact = Icon({ name, size: 24, color: '#356' });
    expect(compact.props).toMatchObject({ source: symbols[name], tintColor: '#356', 'aria-hidden': true });
    const image = Icon({ name, size: 30 });
    expect(image.props.source).toContain('/artwork/' + asset + '.png');
    expect(image.props).toMatchObject({
      resizeMode: 'contain', style: { width: 30, height: 30 },
      accessible: false, accessibilityElementsHidden: true, 'aria-hidden': true,
    });
    expect(image.props.tintColor).toBeUndefined();
    expect(Icon({ name, size: 20, appearance: 'artwork' }).props.source).toBe(image.props.source);
  });

  it('covers every successful order state with distinct artwork and keeps cancellation legible', () => {
    const states = ['placed', 'accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery', 'delivered'] as const;
    const sources = states.map(key => Icon({ name: orderStatusIcon[key], size: 30 }).props.source);
    expect(new Set(sources).size).toBe(states.length);
    for (const source of sources) expect(source).toContain('/artwork/');
    expect(Icon({ name: orderStatusIcon.cancelled, size: 30 }).props.source).toBe(symbols.cancel);
    expect(orderStatusIcon.rejected).toBe('cancel');
  });

  it.each(['symbol', 'artwork'] as const)('announces the label for a standalone %s', appearance => {
    expect(Icon({ name: 'location', appearance, accessibilityLabel: 'Delivery location' }).props).toMatchObject({
      accessible: true, accessibilityRole: 'image', accessibilityLabel: 'Delivery location', 'aria-hidden': false,
    });
  });
});
