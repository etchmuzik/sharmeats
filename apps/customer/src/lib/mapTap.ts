/** The parts of a DOM element the tap rule reads, so it can be unit tested. */
export type StackNode = {
  tagName: string;
  dataset: { streetTile?: string };
  complete?: boolean;
  naturalWidth?: number;
};

/**
 * Whether a tap on the web street map may move the delivery pin. `stack` is
 * document.elementsFromPoint at the tap, topmost first.
 *
 * A failed tile under the finger always blocks the tap: during a zoom the old
 * level's failed tiles stay visible as inactive spans while the new level
 * loads, so the outage set can be briefly empty even though the customer is
 * tapping on a blank area. Once an outage is known, only a loaded active tile
 * counts as map.
 */
export function tapLandsOnStreetMap(stack: readonly StackNode[], outageKnown: boolean): boolean {
  if (stack.some(node => node.dataset.streetTile === 'unavailable')) return false;
  if (!outageKnown) return true;
  return stack.some(node => node.tagName === 'IMG' && node.dataset.streetTile === 'active'
    && node.complete === true && (node.naturalWidth ?? 0) > 0);
}
