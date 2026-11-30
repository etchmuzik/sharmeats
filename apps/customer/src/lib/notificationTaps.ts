interface Tap {
  notification: {
    date: number;
    request: { identifier: string; content: { data?: Record<string, unknown> } };
  };
}

interface TapSource {
  navigationReady: () => boolean;
  onReadyOrForeground: (resume: () => void) => () => void;
  subscribe: (onTap: (response: Tap | null) => void) => { remove(): void };
  last: () => Tap | null;
  clear: () => void;
}

const messageIdPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function tapKey(response: Tap): string {
  const { date, request } = response.notification;
  const messageId = request.content.data?.messageId;
  return typeof messageId === 'string' && messageIdPattern.test(messageId)
    ? messageId : `${request.identifier}/${date}`;
}

/** Expo can deliver one tap through both its saved startup response and its foreground listener. */
export function listenForNotificationTaps(
  source: TapSource,
  handled: Set<string>,
  open: (data: Record<string, unknown>) => void,
  onError: (error: unknown) => void,
): () => void {
  let active = true;
  function handle(response: Tap | null) {
    if (!active || !response) return;
    try {
      const key = tapKey(response);
      if (!handled.has(key)) {
        open(response.notification.request.content.data ?? {});
        handled.add(key);
        if (handled.size > 64) {
          const oldest = handled.values().next();
          if (!oldest.done) handled.delete(oldest.value);
        }
      }
      // A different tap may already be waiting in the OS. Only retire this receipt.
      const last = source.last();
      if (last && tapKey(last) === key) source.clear();
    } catch (error) {
      onError(error);
    }
  }
  let subscription: { remove(): void } | undefined;
  function resume() {
    if (!active || !source.navigationReady()) return;
    try {
      subscription ??= source.subscribe(handle);
      handle(source.last());
    } catch (error) {
      onError(error);
    }
  }
  const stopWaiting = source.onReadyOrForeground(resume);
  resume();
  return () => { active = false; stopWaiting(); subscription?.remove(); };
}
