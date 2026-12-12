/**
 * Build-time feature switches for this dashboard.
 *
 * Menyo Pro is on hold (Dec 2026): every Menyo screen stays out of the
 * dashboard unless the build sets NEXT_PUBLIC_MENYO_ENABLED=true. The code and
 * data stay in place, so bringing it back is a rebuild with the variable set,
 * plus switching `menyo_integration_enabled` back on in the database.
 */
export function menyoVisible(env: string | undefined = process.env.NEXT_PUBLIC_MENYO_ENABLED): boolean {
  return env === 'true';
}
