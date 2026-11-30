import { Image, type ImageSourcePropType } from 'react-native';
import breakfast from '../../assets/coastal/breakfast.png';
import egyptian from '../../assets/coastal/egyptian.png';
import seafood from '../../assets/coastal/seafood.png';
import burgers from '../../assets/coastal/burgers.png';
import type { Cuisine } from '../data/types';
import { useThemeColors } from '../themeProvider';
import { Icon, type IconName } from './Icon';

export type CuisineChoice = Cuisine | 'all';

type Artwork = { image: ImageSourcePropType } | { icon: IconName };

const artwork = {
  all: { icon: 'grid' },
  breakfast: { image: breakfast },
  street_food: { icon: 'streetFood' },
  egyptian: { image: egyptian },
  sweets: { icon: 'dessert' },
  italian: { icon: 'pasta' },
  seafood: { image: seafood },
  sushi: { icon: 'seafood' },
  healthy: { icon: 'leaf' },
  burgers: { image: burgers },
  pizza: { icon: 'pizza' },
  cafe: { icon: 'coffeeCup' },
  asian: { icon: 'chopsticks' },
  late_night: { icon: 'night' },
} satisfies Record<CuisineChoice, Artwork>;

// Browse offers these filters. Other valid cuisines still have artwork on
// discovery cards without merchant photography.
export const BROWSE_CUISINES: readonly CuisineChoice[] = [
  'all', 'breakfast', 'street_food', 'egyptian', 'sweets', 'italian',
  'seafood', 'sushi', 'healthy', 'burgers', 'pizza',
];

export function CuisineArtwork({ cuisine, size }: { cuisine: CuisineChoice; size: number }) {
  const colors = useThemeColors();
  const asset = artwork[cuisine];
  if ('image' in asset) {
    return <Image accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      source={asset.image} resizeMode="contain" style={{ width: size, height: size }} />;
  }
  return <Icon name={asset.icon} size={size} color={colors.sea} />;
}
