import type { KitchenProvider, MealBatch } from '../data/kitchens/types';

export function visibleMealBatches(providers: KitchenProvider[], batches: MealBatch[], now: number) {
  const cooks = new Map(providers.filter(p => p.offers_meals && p.status === 'approved').map(p => [p.id, p]));
  return batches.flatMap(batch => {
    const cook = cooks.get(batch.provider_id);
    const ready = Date.parse(batch.ready_at);
    const cutoff = Date.parse(batch.cutoff_at);
    return cook && !batch.closed && batch.portions_left > 0 && cutoff > now && ready > cutoff
      ? [{ batch, cook, ready }] : [];
  }).sort((a, b) => a.ready - b.ready);
}
