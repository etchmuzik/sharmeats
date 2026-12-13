import type { Restaurant } from '../data/types';
import { radius } from '../theme';
import { MenuPhoto } from './MenuPhoto';

type Props = {
  restaurant: Pick<Restaurant, 'coverImage' | 'cuisines' | 'verticalId'>;
  size: number;
};

export function RestaurantThumbnail({ restaurant, size }: Props) {
  return <MenuPhoto uri={restaurant.coverImage} restaurant={restaurant} cover
    style={{ width: size, height: size, borderRadius: radius.md }} size={Math.min(46, size - 10)} />;
}
