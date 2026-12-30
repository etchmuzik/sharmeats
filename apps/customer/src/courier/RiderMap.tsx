import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import MapView, { Marker, type Region } from '../components/DeliveryMap';
import { radius } from '../theme';

const around = (latitude: number, longitude: number): Region => ({ latitude, longitude, latitudeDelta: 0.03, longitudeDelta: 0.03 });

/** The rider's last position. It moves the camera through the ref, because the
 * web map takes a starting region only. */
export function RiderMap({ lat, lng, title }: { lat: number; lng: number; title: string }) {
  const map = useRef<MapView | null>(null);
  useEffect(() => { map.current?.animateToRegion(around(lat, lng)); }, [lat, lng]);
  return <View testID="courier-map" style={{ height: 190, borderRadius: radius.lg, overflow: 'hidden' }}>
    <MapView ref={map} style={StyleSheet.absoluteFill} initialRegion={around(lat, lng)}>
      <Marker coordinate={{ latitude: lat, longitude: lng }} title={title} />
    </MapView>
  </View>;
}
