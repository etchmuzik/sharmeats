// Pure helpers for find-place. No network and no secrets here.

/** Google's own link shorteners. Nothing else is ever fetched for a pasted link. */
export function isShortMapLink(raw: string): boolean {
  const url = parse(raw);
  if (!url) return false;
  return url.hostname === 'maps.app.goo.gl' || (url.hostname === 'goo.gl' && url.pathname.startsWith('/maps/'));
}

/** A full Google address, safe to hand back to the browser. It is never fetched. */
export function isGoogleLink(raw: string): boolean {
  const url = parse(raw);
  return !!url && /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/.test(url.hostname);
}

function parse(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

/** Trimmed, single-spaced search words, or null when there is nothing usable. */
export function cleanQuery(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const query = value.replace(/\s+/g, ' ').trim();
  return query.length >= 3 && query.length <= 120 ? query : null;
}

/** Same box as is_within_service_area (mig 129); the database still decides. */
export const SERVICE_BOX = { latMin: 27.7, latMax: 28.35, lngMin: 34.2, lngMax: 34.7 };

export function searchUrl(query: string, language: 'ar' | 'en'): string {
  const { latMin, latMax, lngMin, lngMax } = SERVICE_BOX;
  return 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q: query,
    format: 'jsonv2',
    limit: '5',
    bounded: '1',
    viewbox: `${lngMin},${latMax},${lngMax},${latMin}`,
    'accept-language': language,
  });
}

export interface Place { label: string; lat: number; lng: number }

export function toPlaces(rows: unknown): Place[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const label = typeof row?.display_name === 'string' ? row.display_name : '';
    const lat = Number(row?.lat), lng = Number(row?.lon);
    const { latMin, latMax, lngMin, lngMax } = SERVICE_BOX;
    if (!label || !(lat >= latMin && lat <= latMax && lng >= lngMin && lng <= lngMax)) return [];
    // The first parts name the place; the rest repeats the governorate and country.
    return [{ label: label.split(/[,،]\s*/).slice(0, 4).join(', '), lat, lng }];
  });
}
