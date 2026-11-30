import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useT } from '../i18n';
import { useThemeColors } from '../themeProvider';
import { parsePin, type MapPinPickerProps } from './mapPin';

export { SHARM_CENTER, type LatLng } from './mapPin';

// Browser location works on secure origins and localhost. Coordinates also work
// when permission is denied or an order is for a different delivery address.
export function MapPinPicker({ value, onChange, labels }: MapPinPickerProps) {
  const colors = useThemeColors();
  const t = useT();
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [error, setError] = useState<'invalid' | 'gps' | null>(null);
  const [locating, setLocating] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => {
    setLatitude(value ? String(value.lat) : '');
    setLongitude(value ? String(value.lng) : '');
  }, [value?.lat, value?.lng]);

  function applyPin() {
    request.current++;
    setLocating(false);
    const pin = parsePin(latitude, longitude);
    if (!pin) {
      setError('invalid');
      return;
    }
    setError(null);
    onChange(pin);
  }

  function locate() {
    if (!navigator.geolocation) { setError('gps'); return; }
    const pending = ++request.current;
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(position => {
      if (pending !== request.current) return;
      setLocating(false);
      onChange({ lat: position.coords.latitude, lng: position.coords.longitude });
    }, () => {
      if (pending !== request.current) return;
      setLocating(false);
      setError('gps');
    }, { timeout: 8000, maximumAge: 30000 });
  }

  const input = { color: colors.ink, minHeight: 44, borderColor: colors.line, borderWidth: 1, paddingHorizontal: 10 };
  return (
    <View style={{ gap: 8 }}>
      <Pressable accessibilityRole="button" disabled={locating} onPress={locate} style={{ paddingVertical: 12 }}>
        <Text style={{ color: colors.sea }}>{locating ? labels.locating : labels.locateMe}</Text>
      </Pressable>
      <Text style={{ color: colors.ink }}>{t('address.latitude')}</Text>
      <TextInput accessibilityLabel={t('address.latitude')} value={latitude} onChangeText={setLatitude} keyboardType="numbers-and-punctuation" style={input} />
      <Text style={{ color: colors.ink }}>{t('address.longitude')}</Text>
      <TextInput accessibilityLabel={t('address.longitude')} value={longitude} onChangeText={setLongitude} keyboardType="numbers-and-punctuation" style={input} />
      <Pressable accessibilityRole="button" onPress={applyPin} style={{ paddingVertical: 12 }}>
        <Text style={{ color: colors.sea }}>{t('address.setPin')}</Text>
      </Pressable>
      {error && <Text accessibilityLiveRegion="polite" style={{ color: colors.accentDark }}>
        {t(error === 'invalid' ? 'address.invalidCoordinates' : 'address.browserLocationUnavailable')}
      </Text>}
      {!error && value && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink2 }}>{labels.pinned}</Text>}
    </View>
  );
}
