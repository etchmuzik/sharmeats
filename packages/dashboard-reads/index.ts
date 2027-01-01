/**
 * Time limits for the reads behind an order screen. A browser can leave a
 * request unanswered for minutes, and nothing that waits for it can recover.
 */

/** Grows after each failure, so a slow connection is given longer and still loads. */
export function readLimit(failures: number): number {
  return Math.min(15_000 * 2 ** failures, 60_000);
}

/** Quick once, then every ten seconds for as long as the outage lasts. */
export function retryDelay(failures: number): number {
  return failures <= 1 ? 3_000 : 10_000;
}

/** Rejects, and cancels the request, when `run` has not answered within `ms`. */
export async function readWithin<T>(ms: number, run: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Reject first: an aborted query answers with an ordinary error result.
      reject(new Error('READ_TIMED_OUT'));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every read waits for an expired session to be renewed first, so a renewal that
 * never answers would hold up each retry too. The sign-in library tries a
 * cancelled renewal again and keeps the session. Other requests are untouched.
 */
export const fetchWithRenewalLimit: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return url.includes('/auth/v1/token?grant_type=refresh_token') && !init?.signal
    ? fetch(input, { ...init, signal: AbortSignal.timeout(15_000) })
    : fetch(input, init);
};
