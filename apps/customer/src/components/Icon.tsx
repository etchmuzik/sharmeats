import { Ionicons } from '@expo/vector-icons';
import { Image } from 'react-native';
import { useThemeColors } from '../themeProvider';
import bag from '../../assets/delivery-objects/bag.png';
import cloche from '../../assets/delivery-objects/cloche.png';
import hotel from '../../assets/delivery-objects/hotel.png';
import pin from '../../assets/delivery-objects/pin.png';
import receipt from '../../assets/delivery-objects/receipt.png';
import route from '../../assets/delivery-objects/route.png';
import scooter from '../../assets/delivery-objects/scooter.png';

/**
 * The delivery illustrations retain their original colors in both themes.
 * Interface controls use theme-colored Ionicons. Both are decorative unless
 * the caller supplies a standalone accessibility label.
 */
const DELIVERY_OBJECTS = {
  cart: bag,
  mealReady: cloche,
  hotel,
  location: pin,
  orderReceipt: receipt,
  deliveryRoute: route,
  scooter,
};

type DeliveryIconName = keyof typeof DELIVERY_OBJECTS;
type GlyphName =
  | 'search'
  | 'history' // a previous search, replayed
  | 'card'
  | 'cash'
  | 'wallet' // vodafone cash / mobile money
  | 'transfer' // instapay
  | 'receipt' // fawry
  | 'bolt' // ASAP
  | 'calendar'
  | 'trash'
  | 'warning'
  | 'close'
  | 'star'
  | 'chevronForward'
  | 'chevronBack'
  | 'chevronDown'
  | 'beach'
  | 'handoff'
  | 'door'
  | 'walk'
  | 'quiet'
  | 'compass'
  | 'phone'
  | 'chat'
  | 'send'
  | 'check'
  | 'globe'
  | 'currency'
  | 'bell'
  | 'help'
  | 'signout'
  | 'dish' // menu-item photo placeholder
  | 'pill' // pharmacy vertical
  | 'appearance' // theme selection
  | 'gift' // invite friends / referrals
  | 'share'
  | 'person'
  | 'motorbike'
  | 'bicycle'
  | 'car'
  | 'home'
  | 'doc'; // legal documents (terms / privacy)

export type IconName = DeliveryIconName | GlyphName;

function isDeliveryObject(name: IconName): name is DeliveryIconName {
  return name in DELIVERY_OBJECTS;
}

const MAP: Record<GlyphName, keyof typeof Ionicons.glyphMap> = {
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
  bolt: 'flash',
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
  phone: 'call',
  chat: 'chatbubble-ellipses',
  send: 'send',
  check: 'checkmark',
  globe: 'globe-outline',
  currency: 'cash-outline',
  bell: 'notifications-outline',
  help: 'help-circle-outline',
  signout: 'log-out-outline',
  gift: 'gift-outline',
  share: 'share-social-outline',
  person: 'person-outline',
  motorbike: 'bicycle-outline',
  bicycle: 'bicycle-outline',
  car: 'car-outline',
  home: 'home-outline',
  doc: 'document-text-outline',
};

// Filled variants for icons that have an active state (nav tabs mostly).
// Only intents with a meaningful "on" state need an entry; others fall back.
const FILLED_MAP: Partial<Record<GlyphName, keyof typeof Ionicons.glyphMap>> = {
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
  /** Provide only when the icon stands alone (no adjacent text label). */
  accessibilityLabel?: string;
};

export function Icon({ name, size = 18, color, active = false, accessibilityLabel }: Props) {
  const colors = useThemeColors();
  if (isDeliveryObject(name)) {
    return (
      <Image
        source={DELIVERY_OBJECTS[name]}
        resizeMode="contain"
        style={{ width: size, height: size }}
        accessible={!!accessibilityLabel}
        accessibilityElementsHidden={!accessibilityLabel}
        importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole={accessibilityLabel ? 'image' : undefined}
      />
    );
  }
  return (
    <Ionicons
      name={resolveGlyph(name, active)}
      size={size}
      color={color ?? colors.ink}
      accessibilityElementsHidden={!accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
    />
  );
}
