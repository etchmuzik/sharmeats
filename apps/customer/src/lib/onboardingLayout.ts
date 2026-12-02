/** Keep the cover proportional to the phone without crowding out the mood choices. */
export function onboardingHeroHeight(viewportHeight: number): number {
  const height = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  return Math.min(365, Math.max(210, Math.round(height * 0.48) - 50));
}

/** Give translated controls a second row when large text leaves little usable width. */
export function shouldStackOnboardingControls(safeAreaWidth: number, fontScale: number): boolean {
  return safeAreaWidth / Math.max(1, fontScale) < 275;
}
