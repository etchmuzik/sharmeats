import { Image } from 'react-native';
import { useThemeColors } from '../themeProvider';
import { iconImageProps, type Artwork, type IconProps } from '../../../../packages/mobile-icons';
import chat from '../../../../packages/mobile-icons/artwork/chat.png';
import openStore from '../../../../packages/mobile-icons/artwork/openStore.png';
import orderReceipt from '../../../../packages/mobile-icons/artwork/orderReceipt.png';

export type IconName =
  | 'location'
  | 'cart'
  | 'card'
  | 'cash'
  | 'document'
  | 'tier'
  | 'mail'
  | 'lock'
  | 'language'
  | 'receipt'
  | 'calendar'
  | 'warning'
  | 'close'
  | 'chevronForward'
  | 'chevronBack'
  | 'chevronDown'
  | 'hotel'
  | 'beach'
  | 'restaurant'
  | 'check'
  | 'bell'
  | 'signout'
  | 'person'
  | 'clock'
  | 'flame'
  | 'bag'
  | 'phone'
  | 'chat'
  | 'send'
  | 'alert'
  | 'sound'
  | 'mute'
  // Appearance control: the icon reflects which theme mode is active.
  | 'themeAuto'
  | 'themeLight'
  | 'themeDark';

const artwork = {
  chat,
  openStore,
  orderReceipt,
  receipt: orderReceipt,
  restaurant: openStore,
} satisfies Artwork;

export function Icon(props: IconProps & { name: IconName }) {
  const colors = useThemeColors();
  return <Image {...iconImageProps(props, colors.ink, artwork)} />;
}
