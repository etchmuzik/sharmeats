import { useState } from 'react';
import { Image, Text, View, type ViewStyle } from 'react-native';
import type { Restaurant } from '../data/types';
import { useThemeColors } from '../themeProvider';
import { CuisineArtwork } from './CuisineArtwork';
import { useT } from '../i18n';
import { dishIllustration } from '../lib/dishIllustrations';
import { Icon } from './Icon';

type Props = {
  uri?: string;
  style: ViewStyle;
  size: number;
  restaurant?: Pick<Restaurant, 'verticalId' | 'cuisines'> & Partial<Pick<Restaurant, 'slug'>> | null;
  dishName?: string;
  cover?: boolean;
};

export function MenuPhoto(props: Props) {
  // A new URL gets a new lifecycle. A late load from a prior row can never
  // reveal the wrong photo, even when the native image view is recycled.
  return <PhotoFrame key={props.uri ?? ''} {...props} />;
}

export function PhotoFrame({ uri, style, size, restaurant, cover, dishName }: Props) {
  const colors = useThemeColors();
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const drawing = !uri && !cover ? dishIllustration(restaurant?.slug, dishName) : undefined;
  // Product pack shots need their full frame even in the wide item header.
  const product = !cover && uri?.includes('/storage/v1/object/public/catalog-media/dishes/');
  const vertical = restaurant?.verticalId;
  const cuisine = cover && vertical === 'food' ? restaurant?.cuisines?.[0] : undefined;
  return (
    <View accessible={false} style={[style, {
      alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: product ? colors.white : colors.bgSoft,
    }]}>
      {drawing ? <Illustration index={drawing.index} size={size} /> : status !== 'ready' && (cuisine ? <CuisineArtwork cuisine={cuisine} size={size} /> :
        <Icon name={vertical === 'pharmacy' ? 'pill' : vertical === 'grocery' ? 'basket' : 'mealReady'} size={size} />)}
      {!!uri && status !== 'failed' && (
        <Image accessible={false} source={{ uri }} resizeMode={product ? 'contain' : 'cover'} fadeDuration={0}
          style={{ position: 'absolute', width: '100%', height: '100%', opacity: status === 'ready' ? 1 : 0 }}
          onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
      )}
    </View>
  );
}

function Illustration({ index, size }: { index: number; size: number }) {
  const t = useT();
  const colors = useThemeColors();
  return (
    <View style={{ height: '100%', aspectRatio: 1, maxWidth: '100%', overflow: 'hidden', direction: 'ltr' }}>
      <Image accessible={false} source={require('../../assets/menu-illustrations.png')} resizeMode="stretch"
        style={{ position: 'absolute', width: '400%', height: '300%',
          start: (-100 * (index % 4)) + '%' as `${number}%`,
          top: (-100 * Math.floor(index / 4)) + '%' as `${number}%` }} />
      <Text style={{ position: 'absolute', bottom: 1, alignSelf: 'center', paddingHorizontal: 4, borderRadius: 4,
        fontSize: size > 50 ? 13 : 10, color: colors.ink, backgroundColor: colors.bgSoft }}>{t('menu.illustration')}</Text>
    </View>
  );
}
