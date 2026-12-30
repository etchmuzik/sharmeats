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
