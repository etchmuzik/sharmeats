import { useCallback, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { reverseGeocodeAsync } from 'expo-location';
import type { LocationPoint } from '../lib/deviceLocation';

/** Optional, tap-to-fill suggestion from the native geocoder. Never send
 * a web pin to a third-party geocoding endpoint or guess a building number. */
export function useStreetSuggestion(point: LocationPoint | null) {
  const [suggestion, setSuggestion] = useState<{ point: LocationPoint; street: string } | null>(null);
  useFocusEffect(useCallback(() => {
    if (!point || Platform.OS === 'web' || AppState.currentState === 'background') return;
    let active = true;
    reverseGeocodeAsync({ latitude: point.lat, longitude: point.lng }).then(([place]) => {
      if (!active || !place?.street?.trim()) return;
      const street = [place.street.trim(), place.district?.trim()].filter(Boolean).join(', ');
      setSuggestion({ point, street });
    }).catch(() => {}); // The area shortcut and manual entry still work.
    return () => { active = false; };
  }, [point]));
  return suggestion?.point === point ? suggestion.street : null;
}
