import { formatEgp } from './format';
import type { Locale } from '../store/session';

/**
 * React Native radios announce their state through `checked`, not `selected`.
 * Keeping that mapping in one place prevents radio controls from silently
 * degrading to an unannounced visual state.
 */
export function radioAccessibilityState(checked: boolean): { checked: boolean } {
  return { checked };
}

/** The native label replaces the nested option and surcharge text for screen readers. */
export function modifierOptionLabel(group: string, option: string, delta: number, locale: Locale): string {
  const name = `${group}: ${option}`;
  if (delta === 0) return name;
  return `${name}, ${delta > 0 ? '+' : ''}${formatEgp(delta, locale)}`;
}
