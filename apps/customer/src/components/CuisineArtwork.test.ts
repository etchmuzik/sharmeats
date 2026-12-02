import { describe, expect, it, vi } from 'vitest';
import { Image } from 'react-native';
import seafood from '../../assets/coastal/seafood.png';
import { BROWSE_CUISINES, CuisineArtwork } from './CuisineArtwork';
import { Icon } from './Icon';

vi.mock('react-native', () => ({ Image: 'Image' }));
vi.mock('../themeProvider', () => ({ useThemeColors: () => ({ sea: '#336347' }) }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));

describe('cuisine discovery artwork', () => {
  it('retains the established Browse filter set and order', () => {
    expect(BROWSE_CUISINES).toEqual([
      'all', 'breakfast', 'street_food', 'egyptian', 'sweets', 'italian',
      'seafood', 'sushi', 'healthy', 'burgers', 'pizza',
    ]);
  });

  it('gives valid merchant cuisines outside Browse their own artwork', () => {
    for (const [cuisine, name] of [['cafe', 'coffeeCup'], ['asian', 'chopsticks'], ['late_night', 'night']] as const) {
      const icon = CuisineArtwork({ cuisine, size: 28 });
      expect(icon.type).toBe(Icon);
      expect(icon.props).toMatchObject({ name, size: 28 });
    }
  });

  it('uses a theme-colored symbol in every compact filter', () => {
    for (const cuisine of BROWSE_CUISINES) {
      const symbol = CuisineArtwork({ cuisine, size: 24, appearance: 'symbol' });
      expect(symbol.type).toBe(Icon);
      expect(symbol.props).toMatchObject({ size: 24, appearance: 'symbol', color: '#336347' });
    }
  });

  it('retains colored coffee art when a small thumbnail represents the food itself', () => {
    const thumbnail = CuisineArtwork({ cuisine: 'cafe', size: 20 });
    expect(thumbnail.props).toMatchObject({ name: 'coffeeCup', size: 20, appearance: 'artwork' });
  });

  it('uses the category photograph as a decorative image', () => {
    const image = CuisineArtwork({ cuisine: 'seafood', size: 32 });
    expect(image.type).toBe(Image);
    expect(image.props).toMatchObject({ source: seafood, accessible: false, accessibilityElementsHidden: true });
  });
});
