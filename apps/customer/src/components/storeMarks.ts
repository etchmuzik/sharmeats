import type { ImageSourcePropType } from 'react-native';
import type { Storefront } from '../lib/ownedStorefronts';
import market from '../../../../packages/mobile-icons/artwork/openStore.png';
import groceries from '../../../../packages/mobile-icons/artwork/basket.png';
import bakery from '../../assets/services/bakery.png';
import pharmacy from '../../assets/services/pharmacy.png';

// Keep the existing storefront and basket artwork. All four are transparent
// local images, including in the older app versions and when browsing offline.
export const storeMarks = { market, groceries, bakery, pharmacy } satisfies Record<Storefront | 'bakery', ImageSourcePropType>;
export type StoreMark = keyof typeof storeMarks;
