import { expect, it, vi } from 'vitest';
import { listenForNotificationTaps } from './notificationTaps';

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
