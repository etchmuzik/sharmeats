// Pure helpers for partner-join (no I/O, unit-tested).

const REFUSALS = ['PHONE_NOT_CONFIRMED', 'JOIN_INVALID', 'GEO_OUT_OF_AREA', 'LOCATION_REQUIRED', 'ALREADY_LISTED', 'MAYBE_LISTED',
  'ACCOUNT_EXISTS', 'JOIN_UNAVAILABLE', 'NOT_ELIGIBLE'] as const;

/** A refusal the page has words for, or null for anything unexpected. */
export function joinRefusal(error: { code?: string; message?: string }): string | null {
  return error.code === '23514' ? REFUSALS.find((code) => error.message === code)?.toLowerCase() ?? null : null;
}

/** Up to three listings the person may mean: name and area, nothing else. */
export function listedPlaces(details: unknown): { name: string; area: string }[] {
  try {
    const rows = JSON.parse(String(details)) as unknown;
    return Array.isArray(rows) ? rows.filter((r) => typeof r?.name === 'string' && typeof r?.area === 'string')
      .slice(0, 3).map((r) => ({ name: r.name, area: r.area })) : [];
  } catch { return []; }
}

/** What the login has for the moment until the database sets the real one. */
export function temporaryPassword(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
}
