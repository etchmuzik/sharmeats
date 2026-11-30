export interface LatLng {
  lat: number;
  lng: number;
}

/** Naama Bay — the tourist heart of Sharm el-Sheikh. Sensible map center before GPS. */
export const SHARM_CENTER: LatLng = { lat: 27.9158, lng: 34.3299 };
export interface MapPinPickerProps {
  /** Current pin, or null if none placed yet. */
  value: LatLng | null;
  /** Called whenever the pin moves (drag, tap, or locate-me). */
  onChange: (coord: LatLng) => void;
  /**
   * Fires with `true` while a touch is on the map, `false` when it ends. The
   * parent screen must disable its ScrollView during interaction, otherwise
   * the page scrolls when the user tries to pan the map or drag the pin.
   */
  onInteractionChange?: (active: boolean) => void;
  /** Localized strings (so the component stays i18n-agnostic). */
  labels: {
    hint: string; // shown before a pin exists
    pinned: string; // shown after, with coords appended by the parent if desired
    locateMe: string;
    locating: string;
    denied: string; // permission denied — tappable, deep-links to Settings
    failed: string; // permission granted but no GPS fix (timeout / no signal)
  };
  /** Map height. */
  height?: number;
}

/** Accept decimal degrees from a browser keyboard, including a decimal comma. */
export function parsePin(latitude: string, longitude: string): LatLng | null {
  const parse = (field: string) => {
    const decimal = field.trim().replace(',', '.');
    return /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(decimal) ? Number(decimal) : NaN;
  };
  const lat = parse(latitude), lng = parse(longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
