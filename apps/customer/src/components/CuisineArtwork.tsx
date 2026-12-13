import { Image, type ImageSourcePropType } from 'react-native';
import type { Cuisine } from '../data/types';
import { useThemeColors } from '../themeProvider';
import { Icon } from './Icon';
import breakfast from '../../../../packages/mobile-icons/artwork/breakfast.png';
import street_food from '../../../../packages/mobile-icons/artwork/street_food.png';
import egyptian from '../../../../packages/mobile-icons/artwork/egyptian.png';
import seafood from '../../../../packages/mobile-icons/artwork/seafood.png';
import sweets from '../../../../packages/mobile-icons/artwork/sweets.png';
import italian from '../../../../packages/mobile-icons/artwork/italian.png';
import sushi from '../../../../packages/mobile-icons/artwork/sushi.png';
import healthy from '../../../../packages/mobile-icons/artwork/healthy.png';
import burgers from '../../../../packages/mobile-icons/artwork/burgers.png';
import pizza from '../../../../packages/mobile-icons/artwork/pizza.png';
import cafe from '../../../../packages/mobile-icons/artwork/cafe.png';
import asian from '../../../../packages/mobile-icons/artwork/asian.png';
import late_night from '../../../../packages/mobile-icons/artwork/late_night.png';

export type CuisineChoice = Cuisine | 'all';

const photos = {
  breakfast, street_food, egyptian, seafood, sweets, italian, sushi,
  healthy, burgers, pizza, cafe, asian, late_night,
} satisfies Record<Cuisine, ImageSourcePropType>;

// Browse offers these filters. Other valid cuisines still have artwork on
// discovery cards without merchant photography.
export const BROWSE_CUISINES: readonly CuisineChoice[] = [
  'all', 'breakfast', 'street_food', 'egyptian', 'sweets', 'italian',
  'seafood', 'sushi', 'healthy', 'burgers', 'pizza', 'cafe', 'asian', 'late_night',
];

type Props = { cuisine: CuisineChoice; size: number };

export function CuisineArtwork({ cuisine, size }: Props) {
  const colors = useThemeColors();
  const photo = cuisine === 'all' ? undefined : photos[cuisine];
  if (!photo) {
    return <Icon name="grid" size={Math.min(24, size)} color={colors.sea} appearance="symbol" />;
  }
  return (
    <Image
      aria-hidden
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      source={photo}
      resizeMode="contain"
      fadeDuration={0}
      style={{ width: size, height: size }}
    />
  );
}
