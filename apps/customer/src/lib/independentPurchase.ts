/** These third-party venues are purchased from by Sharm Eats. A shared
 * brand, name or neighbourhood never makes another branch eligible. */
const purchaseBranches = new Set([
  '74e068df-c8d1-5fb0-af29-f99a381a7e1f',
  '8881c5bb-3e17-570f-8d4f-f96957e626d7',
  '783ea071-1baa-511e-877b-0ab3f66b448b',
  '5e9092e7-0234-5e53-9e49-caeee7b711eb',
]);

export function isIndependentPurchase(restaurantId?: string | null): boolean {
  return !!restaurantId && purchaseBranches.has(restaurantId);
}
