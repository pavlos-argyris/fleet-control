/* Fleet Control — Push-Only Admin Service Worker (zero fetch caching) */
'use strict';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try {
      payload = { body: event.data ? event.data.text() : '' };
    } catch {
      payload = {};
    }
  }
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim()
    : 'Fleet Control — Υποχρέωση στόλου';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const deepLink = typeof payload.deepLink === 'string' && payload.deepLink.startsWith('/fleet-ui/')
    ? payload.deepLink
    : '/fleet-ui/#/obligations';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/fleet-ui/icons/icon-192.png',
      badge: '/fleet-ui/icons/icon-192.png',
      tag: payload.id ? `fleet-obligation-${payload.id}` : 'fleet-obligation',
      renotify: true,
      data: {
        deepLink,
        domain: payload.domain || '',
        machineId: payload.machineId || ''
      }
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const deepLink = typeof event.notification.data?.deepLink === 'string' &&
    event.notification.data.deepLink.startsWith('/fleet-ui/')
    ? event.notification.data.deepLink
    : '/fleet-ui/#/obligations';

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      if (client.url.includes('/fleet-ui/')) {
        if ('focus' in client) await client.focus();
        client.postMessage({ type: 'fleet:navigate', deepLink });
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(deepLink);
    }
  })());
});
