export type TabScrollState = { y: number; pivot: number; compact: boolean };
export const initialTabs: TabScrollState = { y: 0, pivot: 0, compact: false };

/** Follow direction changes, ignoring overscroll, short feeds and minor finger jitter. */
export function scrollTabs(state: TabScrollState | null, offset: number, range: number): TabScrollState {
  if (!Number.isFinite(offset) || !Number.isFinite(range) || range < 96) return initialTabs;
  const y = Math.min(range, Math.max(0, offset));
  if (!state || y <= 16) return { y, pivot: y, compact: false };
  if (state.compact) {
    const pivot = Math.min(range, Math.max(state.pivot, y));
    return pivot - y >= 20 ? { y, pivot: y, compact: false } : { y, pivot, compact: true };
  }
  const pivot = Math.min(state.pivot, y);
  return y >= 80 && y - pivot >= 48 ? { y, pivot: y, compact: true } : { y, pivot, compact: false };
}

export function tabClearance(bottom: number, bar: number, banner: number) {
  return Math.max(14, bottom) + bar + (banner > 0 ? banner + 10 : 0) + 12;
}
