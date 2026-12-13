import { Image } from 'react-native';
import { useThemeColors } from '../themeProvider';
import { iconImageProps, type Artwork, type IconProps, type SymbolName } from '../../../../packages/mobile-icons';
import basket from '../../../../packages/mobile-icons/artwork/basket.png';
import beach from '../../../../packages/mobile-icons/artwork/beach.png';
import bell from '../../../../packages/mobile-icons/artwork/bell.png';
import cafe from '../../../../packages/mobile-icons/artwork/cafe.png';
import cart from '../../../../packages/mobile-icons/artwork/cart.png';
import chat from '../../../../packages/mobile-icons/artwork/chat.png';
import chef from '../../../../packages/mobile-icons/artwork/chef.png';
import creditBalance from '../../../../packages/mobile-icons/artwork/creditBalance.png';
import delivered from '../../../../packages/mobile-icons/artwork/delivered.png';
import deliveryRoute from '../../../../packages/mobile-icons/artwork/deliveryRoute.png';
import door from '../../../../packages/mobile-icons/artwork/door.png';
import favorite from '../../../../packages/mobile-icons/artwork/favorite.png';
import gift from '../../../../packages/mobile-icons/artwork/gift.png';
import home from '../../../../packages/mobile-icons/artwork/home.png';
import hotel from '../../../../packages/mobile-icons/artwork/hotel.png';
import location from '../../../../packages/mobile-icons/artwork/location.png';
import mealReady from '../../../../packages/mobile-icons/artwork/mealReady.png';
import openStore from '../../../../packages/mobile-icons/artwork/openStore.png';
import orderReceipt from '../../../../packages/mobile-icons/artwork/orderReceipt.png';
import person from '../../../../packages/mobile-icons/artwork/person.png';
import pool from '../../../../packages/mobile-icons/artwork/pool.png';
import promo from '../../../../packages/mobile-icons/artwork/promo.png';
import scooter from '../../../../packages/mobile-icons/artwork/scooter.png';
import search from '../../../../packages/mobile-icons/artwork/search.png';
import star from '../../../../packages/mobile-icons/artwork/star.png';
import verified from '../../../../packages/mobile-icons/artwork/verified.png';

export type IconName = SymbolName;
export type { IconAppearance } from '../../../../packages/mobile-icons';

const artwork = {
  basket,
  beach,
  bell,
  cart,
  chat,
  chef,
  creditBalance,
  deliveryRoute,
  door,
  favorite,
  gift,
  home,
  hotel,
  location,
  mealReady,
  openStore,
  orderReceipt,
  person,
  pool,
  promo,
  scooter,
  search,
  star,
  verified,
  coffeeCup: cafe,
  delivered,
} satisfies Artwork;

export function Icon(props: IconProps) {
  const colors = useThemeColors();
  return <Image {...iconImageProps(props, colors.ink, artwork)} />;
}
