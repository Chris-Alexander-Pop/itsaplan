// Flightdeck service worker: handles Web Push notifications, notification clicks,
// and safe network-first navigation caching (never caching API requests or mutations).

const NAV_CACHE = 'flightdeck-nav-v1';

self.addEventListener('install', () => self.skipWaiting());

// Takes open windows at once: navigate() works only on a window this worker controls.
// Also cleans up older navigation caches on activation.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('flightdeck-nav-') && name !== NAV_CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // The Push button in DevTools sends plain text.
    message = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'Flightdeck', {
      body: message.body,
      tag: message.tag,
      data: { url: message.url },
      icon: '/icon-192.png',
    }),
  );
});

// A page of this app only. Anything else opens the app's start page.
function appUrl(url) {
  if (typeof url !== 'string') return '/';
  try {
    const parsed = new URL(url, self.location.origin);
    return parsed.origin === self.location.origin ? parsed.href : '/';
  } catch {
    return '/';
  }
}

// A click allows one focus() or openWindow() in Chrome, so the window is chosen first: one
// this worker controls, which navigate() accepts, or else a new one.
async function openNotification(url) {
  const windows = await self.clients.matchAll({ type: 'window' });
  const open = windows.find((client) => client.focused) ?? windows[0];
  if (!open) {
    await self.clients.openWindow(url);
    return;
  }
  await open.focus();
  await open.navigate(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openNotification(appUrl(event.notification.data?.url)));
});

// Safe network-first caching for same-origin navigation requests only.
// API requests and non-GET mutations always go straight to the network.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          const cache = await caches.open(NAV_CACHE);
          void cache.put(request, response.clone());
        }
        return response;
      } catch {
        const cache = await caches.open(NAV_CACHE);
        const cached = (await cache.match(request)) ?? (await cache.match('/'));
        if (cached) return cached;
        return new Response(
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flightdeck Offline</title></head><body style="font-family:system-ui,sans-serif;background:#131313;color:#f5f5f5;padding:24px"><h1>You are offline</h1><p>Reconnect to sync alerts, pull requests, and dispatch agents.</p></body></html>',
          {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          },
        );
      }
    })(),
  );
});
