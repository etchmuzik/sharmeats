import { useState } from 'react';
import { Image, View, type ViewStyle } from 'react-native';
import type { Restaurant } from '../data/types';
import { useThemeColors } from '../themeProvider';
import { CuisineArtwork } from './CuisineArtwork';
import { Icon } from './Icon';

type Props = {
  uri?: string;
  style: ViewStyle;
  size: number;
  restaurant?: Pick<Restaurant, 'verticalId' | 'cuisines'> | null;
  cover?: boolean;
};

export function MenuPhoto(props: Props) {
  // A new URL gets a new lifecycle. A late load from a prior row can never
  // reveal the wrong photo, even when the native image view is recycled.
  return <PhotoFrame key={props.uri ?? ''} {...props} />;
}

export function PhotoFrame({ uri, style, size, restaurant, cover }: Props) {
  const colors = useThemeColors();
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const vertical = restaurant?.verticalId;
  const cuisine = cover && vertical === 'food' ? restaurant?.cuisines?.[0] : undefined;
  return (
    <View accessible={false} style={[style, {
      alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: colors.bgSoft,
    }]}>
      {status !== 'ready' && (cuisine ? <CuisineArtwork cuisine={cuisine} size={size} /> :
        <Icon name={vertical === 'pharmacy' ? 'pill' : vertical === 'grocery' ? 'basket' : 'mealReady'} size={size} />)}
      {!!uri && status !== 'failed' && (
        <Image accessible={false} source={{ uri }} resizeMode="cover" fadeDuration={0}
          style={{ position: 'absolute', width: '100%', height: '100%', opacity: status === 'ready' ? 1 : 0 }}
          onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
      )}
    </View>
  );
}
