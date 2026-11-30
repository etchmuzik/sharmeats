import { afterEach, expect, it, vi } from 'vitest';
import { notifyNewOrder } from './notify';

afterEach(() => vi.unstubAllGlobals());
it('issues separate localized alerts for different tickets and links each to its own order ID', async () => {
  const showNotification = vi.fn();
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: () => Promise.resolve({ showNotification }) } });
  await notifyNewOrder('first', 'A1', 'ar');
  await notifyNewOrder('second', 'A2', 'en');
  expect(showNotification).toHaveBeenNthCalledWith(1, 'طلب جديد', expect.objectContaining({
    lang: 'ar', tag: 'sharmeats-order-first', data: { orderId: 'first' },
  }));
  expect(showNotification).toHaveBeenNthCalledWith(2, 'New order', expect.objectContaining({ tag: 'sharmeats-order-second' }));
});
