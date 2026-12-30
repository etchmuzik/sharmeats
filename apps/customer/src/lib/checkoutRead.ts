/**
 * Bound a read that guards checkout. Repository reads can stay pending when
 * connectivity drops. Reject into the screen's existing retry path and ignore
 * later replies, even when the underlying adapter cannot abort its request.
 * Never wrap order creation, payments or any other write.
 */
export async function checkoutRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new Error('Checkout read cancelled');
  let cancel!: () => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error('Checkout read cancelled'));
    timer = setTimeout(() => reject(new Error('Checkout read timed out')), 15_000);
  });
  signal?.addEventListener('abort', cancel);
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
