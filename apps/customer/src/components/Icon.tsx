import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Image, type AccessibilityProps } from 'react-native';
import { useThemeColors } from '../themeProvider';
import bag from '../../assets/delivery-objects/bag.png';
import coffeeCup from '../../assets/delivery-objects/coffeeCup.png';
import cloche from '../../assets/delivery-objects/cloche.png';
import hotel from '../../assets/delivery-objects/hotel.png';
import pin from '../../assets/delivery-objects/pin.png';
import receipt from '../../assets/delivery-objects/receipt.png';
import route from '../../assets/delivery-objects/route.png';
import scooter from '../../assets/delivery-objects/scooter.png';

/** Full-color illustrations accompany larger content. Compact controls use theme-colored symbols. */
const DELIVERY_OBJECTS = {
  cart: bag,
  coffeeCup,
  mealReady: cloche,
  hotel,
  location: pin,
  orderReceipt: receipt,
  deliveryRoute: route,
  scooter,
};

const MAP = {
  cart: 'bag-handle-outline',
  coffeeCup: 'cafe-outline',
  mealReady: 'restaurant-outline',
  hotel: 'bed-outline',
  location: 'location-outline',
  orderReceipt: 'receipt-outline',
  deliveryRoute: 'map-outline',
  breakfast: 'egg-outline',
  dish: 'restaurant-outline',
  pill: 'medkit-outline',
  appearance: 'contrast-outline',
  search: 'search-outline',
  history: 'time-outline',
  card: 'card-outline',
  cash: 'cash-outline',
  wallet: 'phone-portrait-outline',
  transfer: 'swap-horizontal-outline',
  receipt: 'receipt-outline',
  bolt: 'flash-outline',
  calendar: 'calendar-outline',
  trash: 'trash-outline',
  warning: 'warning-outline',
  close: 'close',
  star: 'star',
  chevronForward: 'chevron-forward',
  chevronBack: 'chevron-back',
  chevronDown: 'chevron-down',
  beach: 'umbrella-outline',
  handoff: 'hand-left-outline',
  door: 'log-out-outline',
  walk: 'walk-outline',
  quiet: 'notifications-off-outline',
  compass: 'compass-outline',
  phone: 'call-outline',
  chat: 'chatbubble-ellipses-outline',
  send: 'send-outline',
  check: 'checkmark',
  globe: 'globe-outline',
  currency: 'cash-outline',
  bell: 'notifications-outline',
  help: 'help-circle-outline',
  signout: 'log-out-outline',
  gift: 'gift-outline',
  share: 'share-social-outline',
  person: 'person-outline',
  bicycle: 'bicycle-outline',
  car: 'car-outline',
  home: 'home-outline',
  doc: 'document-text-outline',
  favorite: 'heart-outline',
  copy: 'copy-outline',
  refresh: 'refresh-outline',
  edit: 'create-outline',
  mail: 'mail-outline',
  settings: 'settings-outline',
  privacy: 'shield-checkmark-outline',
  add: 'add',
  remove: 'remove',
  rating: 'star-outline',
  creditBalance: 'wallet-outline',
  grid: 'grid-outline',
  dessert: 'ice-cream-outline',
  streetFood: 'fast-food-outline',
  pizza: 'pizza-outline',
  seafood: 'fish-outline',
  leaf: 'leaf-outline',
  night: 'moon-outline',
  clock: 'time-outline',
  openStore: 'storefront-outline',
  recommend: 'sparkles-outline',
  signIn: 'log-in-outline',
  basket: 'basket-outline',
  people: 'people-outline',
  alcohol: 'wine-outline',
  promo: 'pricetag-outline',
  checkbox: 'square-outline',
  cancel: 'close-circle-outline',
  saved: 'bookmark-outline',
  pool: 'water-outline',
  radioOff: 'radio-button-off',
  radioOn: 'radio-button-on',
  verified: 'checkmark-circle-outline',
} as const satisfies Record<string, keyof typeof Ionicons.glyphMap>;

const MATERIAL_GLYPHS = {
  scooter: 'moped-outline',
  motorbike: 'motorbike',
  tip: 'hand-coin-outline',
  pasta: 'pasta',
  chopsticks: 'noodles',
  glutenFree: 'barley-off',
  vegan: 'sprout-outline',
  spicy: 'chili-medium-outline',
  nuts: 'peanut-outline',
  pork: 'pig-variant-outline',
  chef: 'chef-hat',
} as const satisfies Record<string, keyof typeof MaterialCommunityIcons.glyphMap>;

type GlyphName = keyof typeof MAP;
type DeliveryIconName = keyof typeof DELIVERY_OBJECTS;
type MaterialIconName = keyof typeof MATERIAL_GLYPHS;
export type IconName = GlyphName | MaterialIconName;
export type IconAppearance = 'auto' | 'symbol' | 'artwork';

function isDeliveryObject(name: IconName): name is DeliveryIconName {
  return name in DELIVERY_OBJECTS;
}

function isMaterialGlyph(name: IconName): name is MaterialIconName {
  return name in MATERIAL_GLYPHS;
}

// Filled variants for icons that have an active state (nav tabs mostly).
// Only intents with a meaningful "on" state need an entry; others fall back.
const FILLED_MAP: Partial<Record<GlyphName, keyof typeof Ionicons.glyphMap>> = {
  cart: 'bag-handle',
  orderReceipt: 'receipt',
  checkbox: 'checkbox',
  favorite: 'heart',
  rating: 'star',
  search: 'search',
  receipt: 'receipt',
  gift: 'gift',
  person: 'person',
  star: 'star',
  chat: 'chatbubble-ellipses',
  bell: 'notifications',
  home: 'home',
};

export function resolveGlyph(name: GlyphName, active: boolean): keyof typeof Ionicons.glyphMap {
  if (active && FILLED_MAP[name]) return FILLED_MAP[name] as keyof typeof Ionicons.glyphMap;
  return MAP[name];
}

type Props = {
  name: IconName;
  size?: number;
  color?: string;
  active?: boolean;
  appearance?: IconAppearance;
  /** Provide only when the icon stands alone (no adjacent text label). */
  accessibilityLabel?: string;
};

export function Icon({ name, size = 18, color, active = false, appearance = 'auto', accessibilityLabel }: Props) {
  const colors = useThemeColors();
  const accessibility: AccessibilityProps = {
    'aria-hidden': !accessibilityLabel,
    accessible: Boolean(accessibilityLabel),
    accessibilityElementsHidden: !accessibilityLabel,
    importantForAccessibility: accessibilityLabel ? 'yes' : 'no-hide-descendants',
    accessibilityLabel,
    accessibilityRole: accessibilityLabel ? 'image' : undefined,
  };
  const useArtwork = appearance === 'artwork' || (appearance === 'auto' && size >= 30);
  if (useArtwork && isDeliveryObject(name)) {
    return (
      <Image
        source={DELIVERY_OBJECTS[name]}
        resizeMode="contain"
        style={{ width: size, height: size }}
        {...accessibility}
      />
    );
  }
  const props = { size, color: color ?? colors.ink, ...accessibility };
  return isMaterialGlyph(name)
    ? <MaterialCommunityIcons name={MATERIAL_GLYPHS[name]} {...props} />
    : <Ionicons name={resolveGlyph(name, active)} {...props} />;
}
