/* 9Care AI service worker: shows chat notifications (web push) and opens the chat when tapped. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const url = data.url || '/';
  const chatId = String(data.tag || '').replace(/^chat-/, '');

  event.waitUntil(
    (async () => {
      // Already looking at this chat on the same side (her chat page, or the doctor's chat view):
      // the page shows the new message itself. A doctor testing as a patient on the same phone
      // still gets the doctor's notification.
      const page = new URL(url, self.location.origin).pathname;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = (w) => w.visibilityState === 'visible' && new URL(w.url).pathname === page && w.url.includes(chatId);
      if (chatId && windows.some(open)) return;
      await self.registration.showNotification(data.title || '9Care AI', {
        body: data.body || 'You have a new message.',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        tag: data.tag || undefined,
        renotify: !!data.tag, // a new message in the same chat still buzzes
        data: { url },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if ('navigate' in open) await open.navigate(target).catch(() => {});
        return;
      }
      await self.clients.openWindow(target);
    })()
  );
});
