const CACHE_NAME = 'vaidyaerp-shell-v8';
const SHELL_ASSETS = ['/', '/index.html', '/manifest.json', '/icon.svg', '/logo.png', '/notif-icon.png', '/notif-badge.png', '/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname.startsWith('/api/') || url.origin !== self.location.origin) {
    return;
  }

  // 1. Hashed Vite bundles (/assets/*) are immutable -> 0ms Cache-First
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return res;
        });
      })
    );
    return;
  }

  // 2. HTML navigation & shell assets -> 0ms Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            if (request.mode === 'navigate') {
              caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', res.clone()));
            }
          }
          return res;
        })
        .catch(() => cached || (request.mode === 'navigate' ? caches.match('/index.html') : Response.error()));

      if (cached) {
        event.waitUntil(networkFetch.catch(() => {}));
        return cached;
      }
      return networkFetch;
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: 'MY SYNERGY', body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'MY SYNERGY';
  const icon = !payload.icon || payload.icon === '/logo.png' ? '/notif-icon.png' : payload.icon;
  const badge = !payload.badge || payload.badge === '/logo.png' ? '/notif-badge.png' : payload.badge;
  const options = {
    body: payload.body || '',
    icon,
    badge,
    tag: payload.tag || 'my-synergy',
    renotify: true,
    data: { url: payload.url || '/' },
  };
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'PUSH_RECEIVED', title, body: options.body });
        }
      }),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          if ('navigate' in client) {
            client.navigate(targetUrl).catch(() => {});
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
