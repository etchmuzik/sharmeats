// Sharm Eats merchant dashboard service worker.
//
// Minimal by design: its only job is to make new-order notifications clickable —
// tapping the banner focuses an existing dashboard tab (or opens one). The
// dashboard is a static SPA with a live Supabase Realtime subscription, so the
// page itself decides WHEN to show a notification (reg.showNotification in
// notify.ts); this worker only handles the click. No push/VAPID pipeline here.

self.addEventListener('install', (event) => {
  // Activate immediately so the first load can show clickable notifications.
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      const id = event.notification.data?.orderId;
      const valid = typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
      const target = new URL(valid ? '/#order-' + id : '/', self.location.origin);
      for (const client of allClients) {
        const url = new URL(client.url);
        if (url.origin !== target.origin || url.pathname !== '/') continue;
        // Leave menu editors undisturbed. A same-document hash focuses a ticket.
        const focused = await client.focus();
        focused.postMessage({ type: 'open-order-ticket', hash: target.hash });
        return;
      }
      if (self.clients.openWindow) await self.clients.openWindow(target.href);
    })(),
  );
});
