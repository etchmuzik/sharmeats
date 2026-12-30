/**
 * Reading a restaurant's position from whatever an owner can copy out of
 * Google Maps. Pure functions, no network.
 */
export interface MapPoint { lat: number; lng: number }

/** `exact` is false for a map's viewport centre, which can sit streets away from the place. */
export type MapInput =
  | { kind: 'point'; point: MapPoint; exact: boolean }
  | { kind: 'link'; url: string }
  | { kind: 'text'; query: string };

export const SHARM_CENTRE: MapPoint = { lat: 27.9133, lng: 34.3267 };

// ADVISORY COPY ONLY: gives instant feedback. The authority is Postgres,
// is_within_service_area() reading the service_area_bbox platform_settings row
// (mig 129). If the service area changes, update that row first.
export function inSharm({ lat, lng }: MapPoint): boolean {
  return lat >= 27.7 && lat <= 28.35 && lng >= 34.2 && lng <= 34.7;
}

function latinDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16)).replace(/٫/g, '.').replace(/،/g, ',');
}

const PAIR = String.raw`(-?\d{1,3}(?:\.\d+)?)\s*,\s*[+ ]*(-?\d{1,3}(?:\.\d+)?)`;

function toPoint(lat: string | number, lng: string | number): MapPoint | null {
  const point = { lat: Number(Number(lat).toFixed(6)), lng: Number(Number(lng).toFixed(6)) };
  return Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 ? point : null;
}

function pointInLink(url: string): { point: MapPoint; exact: boolean } | null {
  let text = url;
  try { text = decodeURIComponent(url.replace(/\+/g, ' ')); } catch { /* Read it as it is. */ }
  // The place's own pin comes last; earlier pairs can belong to a photo or a route.
  const pins = [...text.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)];
  const pin = pins.at(-1)
    ?? text.match(new RegExp(String.raw`[?&](?:q|query|destination|daddr)=(?:loc:)?\s*${PAIR}`))
    ?? text.match(new RegExp(String.raw`/(?:search|place|dir)/+${PAIR}`));
  if (pin) {
    const point = toPoint(pin[1], pin[2]);
    return point && { point, exact: true };
  }
  const view = text.match(new RegExp('@' + PAIR)) ?? text.match(new RegExp(String.raw`[?&](?:ll|center)=${PAIR}`));
  const point = view && toPoint(view[1], view[2]);
  return point ? { point, exact: false } : null;
}

/** The place's name in a full Google Maps address, used when it carries no point. */
export function placeNameInLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.match(/\/maps\/place\/([^/@]+)/)?.[1] ?? parsed.searchParams.get('q');
    if (!name) return null;
    // Only the first part: a full postal address rarely matches a place search.
    return decodeURIComponent(name.replace(/\+/g, ' ')).split(/[,،]/)[0].trim() || null;
  } catch {
    return null;
  }
}

export function readMapInput(raw: string): MapInput | null {
  const value = latinDigits(raw).trim();
  if (!value) return null;

  // Google's Share button copies the name and the link together.
  const url = value.match(/https?:\/\/\S+/)?.[0];
  if (url) {
    const found = pointInLink(url);
    return found ? { kind: 'point', ...found } : { kind: 'link', url: url.replace(/^http:/, 'https:') };
  }

  const pair = value.match(new RegExp(String.raw`^\(?\s*${PAIR}\s*\)?$`))
    ?? value.match(/^(-?\d{1,3}\.\d+)\s+(-?\d{1,3}\.\d+)$/);
  const point = pair && toPoint(pair[1], pair[2]);
  if (point) return { kind: 'point', point, exact: true };

  const dms = [...value.matchAll(/(\d{1,3})°\s*(\d{1,2})['′’]\s*(\d{1,2}(?:\.\d+)?)["″”]?\s*([NSEW])/gi)];
  if (dms.length === 2) {
    const [lat, lng] = dms.map(([, d, m, s, side]) =>
      (Number(d) + Number(m) / 60 + Number(s) / 3600) * (/[SW]/i.test(side) ? -1 : 1));
    const fromDms = toPoint(lat, lng);
    if (fromDms) return { kind: 'point', point: fromDms, exact: true };
  }
  return { kind: 'text', query: raw.trim() };
}

/** Zone centres arrive as the hex form of a PostGIS point (SRID 4326, little-endian). */
export function readZoneCentre(value: unknown): MapPoint | null {
  if (typeof value !== 'string' || !/^0101000020e6100000[0-9a-f]{32}$/i.test(value)) return null;
  const bytes = Uint8Array.from({ length: 16 }, (_, i) => parseInt(value.slice(18 + 2 * i, 20 + 2 * i), 16));
  const view = new DataView(bytes.buffer);
  return toPoint(view.getFloat64(8, true), view.getFloat64(0, true));
}

const TILE = 256;

/** Web Mercator: a point's position in pixels on the whole world at this zoom. */
export function project({ lat, lng }: MapPoint, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const sin = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size };
}

export function unproject({ x, y }: { x: number; y: number }, zoom: number): MapPoint {
  const size = TILE * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * y) / size;
  return {
    lat: Number(((180 / Math.PI) * Math.atan(Math.sinh(n))).toFixed(6)),
    lng: Number(((x / size) * 360 - 180).toFixed(6)),
  };
}

export function tilesFor(centre: MapPoint, zoom: number, width: number, height: number) {
  const c = project(centre, zoom);
  const left = c.x - width / 2, top = c.y - height / 2;
  const tiles: { key: string; src: string; left: number; top: number }[] = [];
  for (let x = Math.floor(left / TILE); x * TILE < left + width; x++) {
    for (let y = Math.floor(top / TILE); y * TILE < top + height; y++) {
      tiles.push({ key: `${zoom}/${x}/${y}`, src: `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`,
        left: x * TILE - left, top: y * TILE - top });
    }
  }
  return tiles;
}
