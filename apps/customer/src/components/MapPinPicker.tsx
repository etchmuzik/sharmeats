import { useEffect, useRef } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker, type Region } from './DeliveryMap';
import { IconLabel } from './IconLabel';
import { Icon } from './Icon';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { selection } from '../haptics';
import { nativeMapUnconfigured } from '../lib/nativeMaps';
import { useDirection } from '../lib/direction';
import { SHARM_CENTER } from '../lib/deliveryArea';
import type { LocationPoint } from '../lib/deviceLocation';
import type { useDeliveryLocation } from '../hooks/useDeliveryLocation';
import { useT } from '../i18n';

export { SHARM_CENTER };
export type LatLng = LocationPoint;

function regionFor(point: LatLng, delta: number): Region {
  return { latitude: point.lat, longitude: point.lng, latitudeDelta: delta, longitudeDelta: delta };
}

interface MapPinPickerProps {
  location: ReturnType<typeof useDeliveryLocation>;
  onInteractionChange: (active: boolean) => void;
  areaName?: string;
  pinRequired: boolean;
  disabled: boolean;
}

export function MapPinPicker({ location, onInteractionChange, areaName, pinRequired, disabled }: MapPinPickerProps) {
  const colors = useThemeColors();
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  const mapRef = useRef<MapView | null>(null);
  const { pin, placePin, locate, locating, error } = location;
  const value = pin?.point;
  const coordinates = value && `(${value.lat.toFixed(4)}, ${value.lng.toFixed(4)})`;
  const region = regionFor(value ?? SHARM_CENTER, value ? 0.006 : 0.04);
  const noMap = nativeMapUnconfigured();

  // A manual adjustment shouldn't fight the customer's pan or zoom.
  useEffect(() => {
    if (pin?.accuracy != null) mapRef.current?.animateToRegion(regionFor(pin.point, 0.006), 350);
  }, [pin]);

  const moveTo = (point: LatLng) => {
    if (disabled) return;
    selection();
    placePin(point);
  };

  const message = error === 'outside' ? t('address.outsideSharm')
    : error === 'imprecise' ? t('address.imprecise')
    : error === 'denied' ? t(Platform.OS === 'web' ? 'address.browserLocationDenied' : 'address.locationDenied')
    : error === 'failed' ? t('address.locationFailed') : null;

  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.actions, dir.row]}>
        <Pressable
          testID="address-locate"
          onPress={locate}
          disabled={disabled || locating}
          accessibilityRole="button"
          accessibilityState={{ busy: locating, disabled: disabled || locating }}
          accessibilityLabel={t('address.locateMe')}
          style={[styles.locateBtn, dir.row]}>
          {locating ? <ActivityIndicator size="small" color={colors.sea} />
            : <Icon name="location" size={20} color={colors.sea} />}
          <Text style={[styles.actionText, dir.text]} accessibilityLiveRegion="polite">
            {t(locating ? 'address.locating' : 'address.locateMe')}
          </Text>
        </Pressable>
        {pin && <Pressable testID="address-remove-pin" accessibilityRole="button"
          accessibilityLabel={t('address.removePin')} disabled={disabled} onPress={() => placePin(null)}
          style={styles.remove}>
          <Text style={[styles.hint, dir.text, { textDecorationLine: 'underline' }]}>{t('address.removePin')}</Text>
        </Pressable>}
      </View>

      {!location.optedIn && <Text style={[styles.hint, dir.text]}>{t('address.locationUse')}</Text>}
      <View style={[styles.mapWrap, { height: noMap ? 98 : 214 }]}
        onTouchStart={() => { location.cancel(); onInteractionChange(true); }}
        onTouchEnd={() => onInteractionChange(false)}
        onTouchCancel={() => onInteractionChange(false)}>
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          initialRegion={region}
          showsMyLocationButton={false}
          onMapReady={() => {
            if (pin?.accuracy != null) mapRef.current?.animateToRegion(regionFor(pin.point, 0.006), 0);
          }}
          onPanDrag={location.cancel}
          onPress={e => moveTo({ lat: e.nativeEvent.coordinate.latitude, lng: e.nativeEvent.coordinate.longitude })}>
          {value && (
            <Marker
              draggable
              coordinate={{ latitude: value.lat, longitude: value.lng }}
              onDragEnd={e => moveTo({ lat: e.nativeEvent.coordinate.latitude, lng: e.nativeEvent.coordinate.longitude })}
              pinColor={colors.accent}
            />
          )}
        </MapView>
      </View>
      {value ? (
        <View testID="address-pin-status" accessibilityLiveRegion="polite" style={{ gap: 4 }}>
          {!!areaName && <Text style={[styles.actionText, dir.text]}>{t('address.nearArea', { area: areaName })}</Text>}
          <Text style={[styles.hint, dir.text]}>{t('address.pinned')}{' '}
            {Platform.OS === 'web'
              ? <Text {...{ dir: 'ltr' }} style={{ writingDirection: 'ltr' }}>{coordinates}</Text>
              : `\u2066${coordinates}\u2069`}
          </Text>
          {pin.accuracy != null && (
            <Text style={[styles.hint, dir.text]}>{t('address.checkPin', { meters: Math.ceil(pin.accuracy) })}</Text>
          )}
        </View>
      ) : !locating && !message && !noMap && (
        <Text style={[styles.hint, dir.text]}>{t(pinRequired ? 'address.pinRequired' : 'address.pinHint')}</Text>
      )}
      {message && (error === 'denied' && Platform.OS !== 'web' ? (
        <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button"
          accessibilityLabel={message} style={styles.remove}>
          <IconLabel icon="settings" style={[styles.error, { textDecorationLine: 'underline' }]}>{message}</IconLabel>
        </Pressable>
      ) : (
        <Text accessibilityRole="alert" style={[styles.error, dir.text]}>{message}</Text>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  actions: { flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'space-between' },
  mapWrap: { borderRadius: radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: colors.line },
  locateBtn: {
    minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, flexShrink: 1, gap: 6,
    borderRadius: radius.lg, backgroundColor: colors.seaSoft, alignItems: 'center',
  },
  remove: { minHeight: 44, justifyContent: 'center', flexShrink: 1 },
  actionText: { fontSize: font.sizes.base, fontWeight: font.weights.bold, color: colors.sea, flexShrink: 1 },
  hint: { fontSize: font.sizes.base, color: colors.ink2, fontWeight: font.weights.medium },
  error: { fontSize: font.sizes.base, color: colors.accentText, fontWeight: font.weights.medium },
}));
