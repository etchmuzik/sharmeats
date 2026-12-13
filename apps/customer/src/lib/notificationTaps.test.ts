import { expect, it, vi } from 'vitest';
import { expoTapSource, listenForNotificationTaps } from './notificationTaps';

function tap(identifier: string, date: number, data: Record<string, unknown>) {
  return { notification: { date, request: { identifier, content: { data } } } };
}

function fixture(initial: ReturnType<typeof tap> | null, ready = true) {
  let saved = initial;
  let receive: (r: typeof saved) => void = () => {};
  let resume = () => {};
  const remove = vi.fn();
  const source = {
    navigationReady: () => ready,
    onReadyOrForeground: (callback: () => void) => { resume = callback; return () => { resume = () => {}; }; },
    subscribe: (listener: typeof receive) => { receive = listener; return { remove }; },
    last: () => saved,
    clear: vi.fn(() => { saved = null; }),
  };
  return { source, remove, ready: () => { ready = true; resume(); }, deliver: (r: typeof saved) => receive(r), save: (r: typeof saved) => { saved = r; } };
}

it('consumes a cold-start order tap once across the OS listener, a remount, and a later ordinary launch', () => {
  const data = { route: '/order/123' };
  const order = tap('one', 1, data);
  const os = fixture(order);
  const seen = new Set<string>();
  const open = vi.fn();
  const fail = vi.fn();
  const stop = listenForNotificationTaps(os.source, seen, open, fail);
  os.deliver(order);
  stop();
  os.deliver(tap('after-cleanup', 3, { route: '/support' }));
  listenForNotificationTaps(os.source, seen, open, fail)();
  listenForNotificationTaps(os.source, new Set(), open, fail)();
  expect(open.mock.calls).toEqual([[data]]);
  expect(os.source.clear).toHaveBeenCalledTimes(1);
  expect(fail).not.toHaveBeenCalled();
});

it('keeps a newer support reply pending while processing an earlier order tap', () => {
  const os = fixture(null);
  const open = vi.fn();
  const stop = listenForNotificationTaps(os.source, new Set(), open, vi.fn());
  const order = tap('order', 1, { route: '/order/123' });
  const reply = tap('support', 2, { route: '/support/case/456' });
  os.save(reply);
  os.deliver(order);
  expect(os.source.last()).toBe(reply);
  os.deliver(reply);
  expect(open.mock.calls).toEqual([[order.notification.request.content.data], [reply.notification.request.content.data]]);
  expect(os.source.last()).toBeNull();
  stop();
});

it('retains a tap after a routing failure and deduplicates redelivery by the minted message ID', () => {
  const data = { messageId: '82e834c0-ba1f-49a6-b182-160cbcf23ff2', route: '/support' };
  const original = tap('original', 1, data);
  const os = fixture(original);
  const open = vi.fn().mockImplementationOnce(() => { throw new Error('navigation unavailable'); });
  const fail = vi.fn();
  listenForNotificationTaps(os.source, new Set(), open, fail);
  expect(os.source.last()).toBe(original);
  os.ready();
  os.deliver(tap('another-provider-request', 2, data));
  expect(fail).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledTimes(2);
  expect(os.source.clear).toHaveBeenCalledOnce();
});

it('waits for the navigator and opens the latest saved tap when the startup screen is ready', () => {
  const first = tap('one', 1, { route: '/order/123' });
  const newer = tap('two', 2, { route: '/support' });
  const os = fixture(first, false);
  const open = vi.fn();
  const stop = listenForNotificationTaps(os.source, new Set(), open, vi.fn());
  os.save(newer);
  expect(open).not.toHaveBeenCalled();
  os.ready();
  os.ready();
  expect(open.mock.calls).toEqual([[newer.notification.request.content.data]]);
  stop();
});


it('recovers a live-only tap before navigation mounts and removes the Expo listeners on sign-out', () => {
  const notice = tap('kitchen', 1, { event: 'new_message', orderId: 'sample-order' });
  let ready = false;
  let navReady = () => {};
  let appChange = (_state: string) => {};
  let deliver = (_tap: typeof notice) => {};
  const removeReady = vi.fn();
  const removeApp = vi.fn();
  const removeTap = vi.fn();
  const source = expoTapSource(
    { isReady: () => ready, addListener: (_event, fn) => { navReady = fn; return removeReady; } },
    { addEventListener: (_event, fn) => { appChange = fn; return { remove: removeApp }; } },
    {
      addNotificationResponseReceivedListener: fn => { deliver = fn; return { remove: removeTap }; },
      getLastNotificationResponse: () => null,
      clearLastNotificationResponse: () => { throw new Error('no saved receipt to clear'); },
    },
  );
  const open = vi.fn();
  const onError = vi.fn();
  const stop = listenForNotificationTaps(source, new Set(), open, onError);
  deliver(notice);
  expect(open).not.toHaveBeenCalled();
  ready = true;
  navReady();
  appChange('active');
  deliver(notice);
  stop();
  deliver(tap('after-sign-out', 2, { event: 'another-message' }));
  expect(open.mock.calls).toEqual([[notice.notification.request.content.data]]);
  expect(onError).not.toHaveBeenCalled();
  expect(removeReady).toHaveBeenCalledOnce();
  expect(removeApp).toHaveBeenCalledOnce();
  expect(removeTap).toHaveBeenCalledOnce();
});

it('retries a live-only navigation failure on foreground even if Expo has no saved response', () => {
  const os = fixture(null);
  const open = vi.fn().mockImplementationOnce(() => { throw new Error('navigator resetting'); });
  const notice = tap('driver', 2, { event: 'driver_handoff_update' });
  const stop = listenForNotificationTaps(os.source, new Set(), open, vi.fn());
  os.deliver(notice);
  os.ready();
  os.ready();
  expect(open.mock.calls).toEqual([[notice.notification.request.content.data], [notice.notification.request.content.data]]);
  stop();
});

it('consumes diagnostic taps without opening a route or displacing a later order tap', () => {
  const test = tap('test', 1, { event: 'notification_test', route: '/order/hidden' });
  const os = fixture(test);
  const open = vi.fn();
  const stop = listenForNotificationTaps(os.source, new Set(), open, vi.fn());
  os.deliver(test);
  expect(open).not.toHaveBeenCalled();
  expect(os.source.clear).toHaveBeenCalledOnce();
  os.deliver(tap('next', 2, { route: '/order/next' }));
  expect(open).toHaveBeenCalledExactlyOnceWith({ route: '/order/next' });
  stop();
});
