// A pending checkout may have committed: recovery always wins over blocking
// new orders. A prescription basket cannot start a new checkout or route around
// its required removal, even if the venue cannot accept cash.
export function cartCheckoutAction(input: {
  pending: boolean;
  hasPrescription: boolean;
  cashUnavailable: boolean;
  invalidQuantity: boolean;
}): 'recover' | 'removePrescription' | 'chooseNearby' | 'invalidQuantity' | 'checkout' {
  if (input.pending) return 'recover';
  if (input.hasPrescription) return 'removePrescription';
  if (input.cashUnavailable) return 'chooseNearby';
  if (input.invalidQuantity) return 'invalidQuantity';
  return 'checkout';
}
