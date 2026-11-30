/**
 * Parse a Postgres timestamp to epoch ms, safely on Hermes (the on-device JS
 * engine). PostgREST returns ISO-8601 ("...T...+00:00") which Hermes parses, but
 * Realtime postgres_changes delivers the raw WAL form ("2026-06-27 23:36:59+00":
 * space separator, no colon in the offset) which Hermes' Date parser REJECTS
 * (returns NaN) — Node/V8 is lenient and hides this. A NaN etaAt then renders as
 * "NaN min" on the tracking screen the moment a status update arrives. Normalize
 * the space→T and the "+00"→"+00:00" offset so both forms parse to the real instant.
 */
export function timestampMs(s: unknown): number | undefined {
  if (typeof s === 'number') return Number.isFinite(new Date(s).getTime()) ? s : undefined;
  if (typeof s !== 'string') return undefined;
  const iso = s.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  let ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) ms = new Date(s).getTime(); // last resort for already-ISO strings
  return Number.isNaN(ms) ? undefined : ms;
}
