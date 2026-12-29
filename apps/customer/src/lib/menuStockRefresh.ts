import type { MenuItem } from '../data/types';

// A stocked prescription product remains visible in the catalog. The app
// cannot accept it in a basket until prescription approval exists (migration 306).
export function isItemOrderable(item: Pick<MenuItem, 'isAvailable' | 'requiresPrescription'>): boolean {
  return item.isAvailable === true && !item.requiresPrescription;
}

export const menuStockPollMs = 30_000;

/** A visible paused option has a deadline. Dishes hidden by RLS are discovered by the bounded poll. */
export function nextMenuStockRead(items: MenuItem[], now: number): number {
  let delay = menuStockPollMs;
  for (const item of items) {
    for (const group of item.modifiers) {
      for (const option of group.options) {
        if (option.isAvailable !== false || !option.restockAt) continue;
        const deadline = Date.parse(option.restockAt);
        if (deadline > now) delay = Math.min(delay, Math.max(1000, deadline - now + 250));
      }
    }
  }
  return delay;
}

export type StockSelection = Record<string, Map<string, number>>;

export function unavailableStockChoices(item: MenuItem, selection: StockSelection) {
  const missing: { groupId: string; optionId: string; name?: string }[] = [];
  for (const [groupId, choices] of Object.entries(selection)) {
    const group = item.modifiers.find(candidate => candidate.id === groupId);
    for (const [optionId, quantity] of choices) {
      const option = group?.options.find(candidate => candidate.id === optionId);
      if (!option || option.isAvailable === false || quantity > (option.maxQuantity ?? 1)) {
        missing.push({ groupId, optionId, name: option?.name });
      }
    }
  }
  return missing;
}

/** Start one scoped read; use the returned refresh operation on foreground or reconnection. */
export function watchMenuStock<T>(read: () => Promise<T>, accept: (value: T) => number, fail: () => void, paused: () => boolean) {
  let active = true;
  let busy = false;
  let timer: ReturnType<typeof setTimeout>;
  async function refresh() {
    clearTimeout(timer);
    if (!active || busy || paused()) return;
    busy = true;
    let delay = menuStockPollMs;
    try {
      const result = await read();
      if (active) delay = accept(result);
    } catch {
      if (active) fail();
    } finally {
      busy = false;
      if (active) timer = setTimeout(() => { void refresh(); }, delay);
    }
  }
  void refresh();
  return { refresh, stop() { active = false; clearTimeout(timer); } };
}
