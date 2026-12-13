import { Image } from 'react-native';
import { useThemeColors } from '../themeProvider';
import { iconImageProps, type Artwork, type IconProps } from '../../../../packages/mobile-icons';
import chat from '../../../../packages/mobile-icons/artwork/chat.png';
import orderReceipt from '../../../../packages/mobile-icons/artwork/orderReceipt.png';
import trophy from '../../../../packages/mobile-icons/artwork/trophy.png';

export type IconName =
  | 'location'
  | 'search'
  | 'cart'
  | 'card'
  | 'cash'
  | 'wallet' // vodafone cash / mobile money
  | 'transfer' // instapay
  | 'receipt' // fawry
  | 'bolt' // ASAP
  | 'calendar'
  | 'clock' // offer expiry countdown
  | 'trash'
  | 'warning'
  | 'close'
  | 'star'
  | 'chevronForward'
  | 'chevronBack'
  | 'chevronDown'
  | 'hotel'
  | 'beach'
  | 'handoff'
  | 'door'
  | 'walk'
  | 'quiet'
  | 'compass'
  | 'navigate'
  | 'restaurant'
  | 'phone'
  | 'chat'
  | 'check'
  | 'globe'
  | 'currency'
  | 'bell'
  | 'help'
  | 'signout'
  | 'person'
  | 'history'
  | 'document'
  | 'trophy'
  // Appearance control: the icon reflects which theme mode is active.
  | 'themeAuto'
  | 'themeLight'
  | 'themeDark'
  // Handoff photo capture (proof of delivery).
  | 'camera';

const artwork = {
  chat,
  orderReceipt,
  trophy,
  receipt: orderReceipt,
} satisfies Artwork;

export function Icon(props: IconProps & { name: IconName }) {
  const colors = useThemeColors();
  return <Image {...iconImageProps(props, colors.ink, artwork)} />;
}
