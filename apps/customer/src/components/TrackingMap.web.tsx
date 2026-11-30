import type { ReactNode } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useThemeColors } from '../themeProvider';

// The order screen supplies its localized destination and driver markers. On
// web, show the authoritative coordinates without loading a native map module.
export default function TrackingMap({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const colors = useThemeColors();
  return <View style={[style, { justifyContent: 'center', alignItems: 'center', gap: 8, backgroundColor: colors.sand }]}>{children}</View>;
}

export function Marker({ coordinate, children }: { coordinate: { latitude: number; longitude: number }; children: ReactNode }) {
  const colors = useThemeColors();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    {children}
    <Text selectable style={{ color: colors.ink }}>{coordinate.latitude.toFixed(5)}, {coordinate.longitude.toFixed(5)}</Text>
  </View>;
}
