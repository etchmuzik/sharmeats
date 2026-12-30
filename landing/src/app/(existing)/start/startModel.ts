export type StartKind = 'driver' | 'restaurant';
export type StartLanguage = 'en' | 'ar';
export interface StartLink { kind: StartKind; token: string }
export interface StartLogin { name: string; login: string; password: string }

/** Kept only until this tab closes, so a phone that reloads the page after the
 *  app download still has the link. The link itself ends at the first sign-in. */
export const START_STORAGE = 'sharmeats.start-link.v1';

/** The secret travels after the #, which browsers never send to a server. */
export function linkFrom(hash: string): StartLink | null {
  const match = /^#?(driver|restaurant)=([0-9a-f]{40})$/.exec(hash);
  return match ? { kind: match[1] as StartKind, token: match[2] } : null;
}

export function loginFrom(data: unknown): StartLogin | null {
  const row = data as Partial<StartLogin> | null;
  return typeof row?.login === 'string' && row.login && typeof row.password === 'string' && row.password
    ? { name: typeof row.name === 'string' ? row.name : '', login: row.login, password: row.password } : null;
}

export function phoneOf(userAgent: string): 'ios' | 'android' {
  return /iPhone|iPad|iPod/.test(userAgent) ? 'ios' : 'android';
}
