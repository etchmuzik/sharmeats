import { describe, expect, it, vi } from 'vitest';
import { Image } from 'react-native';
import { BROWSE_CUISINES, CuisineArtwork } from './CuisineArtwork';
import { CuisineChip } from './CuisineChip';
import { Icon } from './Icon';

vi.mock('react-native', () => ({ Image: 'Image', View: 'View', Text: 'Text' }));
vi.mock('../themeProvider', () => ({
  useThemeColors: () => ({ sea: '#336347' }),
  makeStyles: (factory: (colors: object) => unknown) => () => factory({}),
}));
vi.mock('./PressableScale', () => ({ PressableScale: 'PressableScale' }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));

describe('cuisine discovery artwork', () => {
  it('keeps the original order and exposes the three additional cuisines', () => {
    expect(BROWSE_CUISINES).toEqual([
      'all', 'breakfast', 'street_food', 'egyptian', 'sweets', 'italian',
      'seafood', 'sushi', 'healthy', 'burgers', 'pizza', 'cafe', 'asian', 'late_night',
    ]);
  });

  it('renders every food category with its own decorative photo', () => {
    for (const cuisine of [...BROWSE_CUISINES, 'cafe', 'asian', 'late_night'] as const) {
      if (cuisine === 'all') continue;
      const image = CuisineArtwork({ cuisine, size: 44 });
      expect(image.type).toBe(Image);
      expect(image.props.source).toContain('/artwork/' + cuisine + '.png');
      expect(image.props).toMatchObject({
        accessible: false, accessibilityElementsHidden: true, style: { width: 44, height: 44 },
      });
    }
  });

  it('uses a compact grid for All', () => {
    const icon = CuisineArtwork({ cuisine: 'all', size: 44 });
    expect(icon.type).toBe(Icon);
    expect(icon.props).toMatchObject({ name: 'grid', size: 24, appearance: 'symbol', color: '#336347' });
  });

  it('keeps the 44 px photo inside the 56 px circle with one localized press target', () => {
    const onPress = vi.fn();
    const chip = CuisineChip({ cuisine: 'egyptian', label: 'أكل مصري', active: true, onPress });
    expect(chip.props).toMatchObject({ accessibilityLabel: 'أكل مصري', accessibilityState: { selected: true } });
    const circle = chip.props.children[0];
    expect(circle.props.style[0]).toMatchObject({ width: 56, height: 56 });
    expect(circle.props.children.props).toMatchObject({ cuisine: 'egyptian', size: 44 });
    chip.props.onPress();
    expect(onPress).toHaveBeenCalledOnce();
  });
});
