import { useState, type ReactNode } from 'react';
import { Image, Text, View } from 'react-native';
import type { Restaurant } from '../data/types';
import { radius } from '../theme';
import { useThemeColors } from '../themeProvider';
import { MenuPhoto } from './MenuPhoto';

type Props = {
  restaurant: Pick<Restaurant, 'name' | 'coverImage' | 'logo' | 'cuisines' | 'verticalId'>;
  size: number;
};

export function RestaurantThumbnail({ restaurant, size }: Props) {
  const fallback = restaurant.verticalId === 'food'
    ? <RestaurantInitials name={restaurant.name} size={size} />
    : <MenuPhoto uri={restaurant.coverImage} restaurant={restaurant} cover
    style={{ width: size, height: size, borderRadius: radius.md }} size={Math.min(46, size - 10)} />;
  return restaurant.logo
    ? <RestaurantLogo key={restaurant.logo} uri={restaurant.logo} size={size} fallback={fallback} />
    : fallback;
}

// A missing or broken logo must never substitute a dish for the brand.
function RestaurantInitials({ name, size }: { name: string; size: number }) {
  const colors = useThemeColors();
  const letters = name.split('·')[0].trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('');
  return (
    <View accessible={false} style={{
      width: size, height: size, borderRadius: radius.md, backgroundColor: colors.bgSoft,
      alignItems: 'center', justifyContent: 'center',
    }}>
      <Text style={{ color: colors.ink, fontSize: size * 0.35, fontWeight: '700' }}>{letters.toUpperCase()}</Text>
    </View>
  );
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
      backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, padding: Math.ceil(size * 0.07),
    }}>
      <Image accessible={false} source={{ uri }} resizeMode="contain" fadeDuration={0}
        style={{ width: '100%', height: '100%', opacity: status === 'ready' ? 1 : 0 }}
        onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
    </View>
  );
}
