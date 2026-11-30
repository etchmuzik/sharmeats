import { forwardRef } from 'react';
import { Text, View } from 'react-native';
import { nativeMapUnconfigured } from '../lib/nativeMaps';
import NativeMapView, { type MapViewProps } from 'react-native-maps';
import { useT } from '../i18n';
import { useThemeColors } from '../themeProvider';

export { Marker, type Region } from 'react-native-maps';

type DeliveryMap = NativeMapView;
const DeliveryMap = forwardRef<NativeMapView, MapViewProps>(function DeliveryMap(props, ref) {
  const t = useT();
  const colors = useThemeColors();
  if (nativeMapUnconfigured()) {
    return <View testID="native-map-unavailable" style={[props.style, {
      alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, backgroundColor: colors.bg,
    }]}>
      <Text style={{ color: colors.ink, textAlign: 'center' }}>
        {t(props.onPress ? 'address.nativeMapUnavailable' : 'order.streetMapUnavailable')}
      </Text>
    </View>;
  }
  return <NativeMapView ref={ref} {...props} />;
});

export default DeliveryMap;
