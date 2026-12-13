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
  // The native listener can fire before the router is mounted or before Expo has saved the response.
  let pending: Tap | null = null;
  function handle(response: Tap | null) {
    if (!active || !response) return;
    pending = response;
    try {
      if (!source.navigationReady()) return;
      const key = tapKey(response);
      if (!handled.has(key)) {
        const data = response.notification.request.content.data ?? {};
        // A diagnostic tap acknowledges the banner without changing screens.
        if (data.event !== 'notification_test') open(data);
        handled.add(key);
        if (handled.size > 64) {
          const oldest = handled.values().next();
          if (!oldest.done) handled.delete(oldest.value);
        }
      }
      // A different tap may already be waiting in the OS. Only retire this receipt.
      const last = source.last();
      if (last && tapKey(last) === key) source.clear();
      pending = null;
    } catch (error) {
      onError(error);
    }
  }
  let subscription: { remove(): void } | undefined;
  function resume() {
    if (!active) return;
    try {
      subscription ??= source.subscribe(handle);
      if (!source.navigationReady()) return;
      const saved = source.last();
      // Some shells deliver a live tap while still exposing the last handled receipt.
      const savedAlreadyHandled = saved && handled.has(tapKey(saved));
      handle(savedAlreadyHandled && pending ? pending : (saved ?? pending));
    } catch (error) {
      onError(error);
    }
  }
  const stopWaiting = source.onReadyOrForeground(resume);
  resume();
  return () => { active = false; pending = null; stopWaiting(); subscription?.remove(); };
}

interface ReadyNavigation {
  isReady(): boolean;
  addListener(event: 'ready', callback: () => void): () => void;
}

interface AppLifecycle {
  addEventListener(event: 'change', callback: (state: string) => void): { remove(): void };
}

interface ExpoNotifications {
  addNotificationResponseReceivedListener(listener: (response: Tap) => void): { remove(): void };
  getLastNotificationResponse(): Tap | null;
  clearLastNotificationResponse(): void;
}

export function expoTapSource(
  navigation: ReadyNavigation, appState: AppLifecycle, notifications: ExpoNotifications,
): TapSource {
  return {
    navigationReady: () => navigation.isReady(),
    onReadyOrForeground: resume => {
      const stopReady = navigation.addListener('ready', resume);
      const foreground = appState.addEventListener('change', state => { if (state === 'active') resume(); });
      return () => { stopReady(); foreground.remove(); };
    },
    subscribe: listener => notifications.addNotificationResponseReceivedListener(listener),
    last: () => notifications.getLastNotificationResponse(),
    clear: () => notifications.clearLastNotificationResponse(),
  };
}

export type NotificationTestResult = 'queued' | 'rate_limited' | 'unregistered' | 'unavailable';

/** Test only the signed-in installation. A successful queue handoff says
 * nothing about OS display, sound settings or Expo delivery. */
export async function requestNotificationTest(
  surface: 'customer' | 'driver' | 'restaurant',
  token: string,
  invoke: (args: { p_app_surface: string; p_token: string }) =>
    PromiseLike<{ data: unknown; error: unknown }>,
): Promise<NotificationTestResult> {
  if (!/^(?:Expo|Exponent)PushToken\[[^\s\[\]]+\]$/.test(token)) return 'unregistered';
  try {
    const { data, error } = await invoke({ p_app_surface: surface, p_token: token });
    if (!error && (data === 'queued' || data === 'rate_limited' || data === 'unregistered')) return data;
  } catch {
    // Do not log device tokens or automatically retry a possibly accepted request.
  }
  return 'unavailable';
}
