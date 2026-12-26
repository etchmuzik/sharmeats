// Keep the comparison durable without adding plaintext phone numbers, delivery
// instructions, pins or room numbers to the persisted basket.
export type CheckoutSnapshot = { addressId: string; totalEgp: number; fingerprint: string };

export async function checkoutSnapshot(addressId: string, totalEgp: number, request: string): Promise<CheckoutSnapshot | null> {
  try {
    const { digestStringAsync, CryptoDigestAlgorithm } = await import('expo-crypto');
    const fingerprint = await digestStringAsync(CryptoDigestAlgorithm.SHA256, request);
    return { addressId, totalEgp, fingerprint };
  } catch {
    // A legacy or unavailable fingerprint means a receipt cannot retire a draft.
    return null;
  }
}

export function readCheckoutSnapshot(snapshot?: CheckoutSnapshot | null): CheckoutSnapshot | null {
  if (typeof snapshot?.addressId !== 'string' || !snapshot.addressId ||
      !Number.isFinite(snapshot.totalEgp) || typeof snapshot.fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(snapshot.fingerprint)) return null;
  return { addressId: snapshot.addressId, totalEgp: snapshot.totalEgp, fingerprint: snapshot.fingerprint };
}

export function sameCheckout(a: CheckoutSnapshot | null, b: CheckoutSnapshot | null): boolean {
  return !!a && !!b && a.fingerprint === b.fingerprint && a.addressId === b.addressId && a.totalEgp === b.totalEgp;
}

export async function lookupCheckoutReceipt(lookup: () => Promise<string | null>) {
  try {
    const id = await lookup();
    if (id === null) return { status: 'missing' } as const;
    if (id) return { status: 'found', id } as const;
  } catch {
    // A failed read cannot establish that the previous attempt was rejected.
  }
  return { status: 'unknown' } as const;
}
