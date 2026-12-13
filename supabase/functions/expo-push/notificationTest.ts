import { type Locale, normalizeLocale } from './copy.ts';
import { isExpoPushToken } from './projectBatches.ts';

export interface TestDevice { token: string; app_surface: string; locale: string | null }

const copy: Record<Locale, [string, string]> = {
  en: ['Test notification', 'This device received your Sharm Eats test.'],
  ar: ['إشعار تجريبي', 'وصل إشعار شرم إيتس التجريبي إلى هذا الجهاز.'],
  de: ['Testbenachrichtigung', 'Dieses Gerät hat deinen Test von Sharm Eats empfangen.'],
  it: ['Notifica di prova', 'Questo dispositivo ha ricevuto la prova di Sharm Eats.'],
  ru: ['Проверка уведомлений', 'На это устройство пришло тестовое уведомление Sharm Eats.'],
};

// The caller supplies only a one-use ID. Resolve the device, presentation
// and language on the server. Never retry a test or enter order fan-out.
export async function sendNotificationTest(
  requestId: unknown,
  claim: (id: string) => Promise<TestDevice | null>,
  send: typeof fetch = fetch,
): Promise<Response> {
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId)) {
    return new Response('invalid test request', { status: 400 });
  }
  try {
    const device = await claim(requestId);
    if (!device) return new Response('no eligible test device');
    const { app_surface: app, token, locale } = device;
    if (!isExpoPushToken(token) || (app !== 'customer' && app !== 'driver' && app !== 'restaurant')) {
      return new Response('invalid test registration', { status: 422 });
    }
    const [title, body] = copy[normalizeLocale(locale)];
    const channelId = { customer: 'default', driver: 'offers', restaurant: 'orders' }[app];
    const response = await send('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify([{
        to: token, title, body, priority: 'high', channelId, sound: 'default', ttl: 30,
        data: { event: 'notification_test' },
      }]),
    });
    if (response.ok) {
      const { data } = await response.json();
      if (Array.isArray(data) && data.length === 1 && data[0]?.status === 'ok' && data[0]?.id) {
        return new Response('test accepted by Expo');
      }
    }
    return new Response('test rejected', { status: 502 });
  } catch {
    // Keep secrets and provider details out of pg_net response logs.
    return new Response('test unavailable', { status: 503 });
  }
}
