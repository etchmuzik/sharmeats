import { useState, type ReactNode } from 'react';
import { Image, View } from 'react-native';
import type { Restaurant } from '../data/types';
import { radius } from '../theme';
import { useThemeColors } from '../themeProvider';
import { MenuPhoto } from './MenuPhoto';

type Props = {
  restaurant: Pick<Restaurant, 'coverImage' | 'logo' | 'cuisines' | 'verticalId'>;
  size: number;
};

export function RestaurantThumbnail({ restaurant, size }: Props) {
  const cover = <MenuPhoto uri={restaurant.coverImage} restaurant={restaurant} cover
    style={{ width: size, height: size, borderRadius: radius.md }} size={Math.min(46, size - 10)} />;
  return restaurant.logo
    ? <RestaurantLogo key={restaurant.logo} uri={restaurant.logo} size={size} fallback={cover} />
    : cover;
}

// Keep the whole mark visible, including wide wordmarks. The key resets the
// load state when a recycled list cell starts displaying a different venue.
export function RestaurantLogo({ uri, size, fallback = null }: { uri: string; size: number; fallback?: ReactNode }) {
  const colors = useThemeColors();
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  if (status === 'failed') return fallback;
  return (
    <View accessible={false} style={{
      width: size, height: size, borderRadius: radius.md, overflow: 'hidden',
      backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line,
    }}>
      <Image accessible={false} source={{ uri }} resizeMode="contain" fadeDuration={0}
        style={{ width: '100%', height: '100%', opacity: status === 'ready' ? 1 : 0 }}
        onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
    </View>
  );
}
