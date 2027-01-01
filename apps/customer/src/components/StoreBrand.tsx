import { Image, Text, View } from 'react-native';
import type { Storefront } from '../lib/ownedStorefronts';

// The existing Sharm Eats wordmark stays legible on a light background in
// either theme. Use the same lockup at every pickup point.
const brands = {
  market: { label: 'Mart', bg: '#FFEDCD', ink: '#873F07' },
  groceries: { label: 'Grocery', bg: '#E3F3DA', ink: '#20562D' },
  pharmacy: { label: 'Pharmacy', bg: '#D8F3F1', ink: '#06534F' },
};

export function StoreBrand({ store, size }: { store: Storefront; size: number }) {
  const brand = brands[store];
  return (
    <View accessible={false} style={{
      width: size, height: size * 0.84, borderRadius: size * 0.14,
      backgroundColor: brand.bg, alignItems: 'center', justifyContent: 'center', direction: 'ltr',
    }}>
      <Image accessible={false} source={require('../../assets/coastal/wordmark-green-ink.png')}
        resizeMode="contain" style={{ width: size * 0.85, height: size * 0.19 }} />
      <Text accessible={false} allowFontScaling={false} numberOfLines={1}
        style={{ color: brand.ink, fontWeight: '800', fontSize: size * 0.152, lineHeight: size * 0.21 }}>
        {brand.label}
      </Text>
    </View>
  );
}
