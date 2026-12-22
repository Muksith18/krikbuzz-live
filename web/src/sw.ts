/// <reference lib="webworker" />
/**
 * Service worker (bonus: PWA that works offline for the scorecard + wicket pushes).
 *  - precaches the app shell, so the app opens with no network
 *  - API reads for matches / balls / scorecard are NetworkFirst: live when online,
 *    the last saved copy when offline
 *  - shows wicket push notifications and focuses the match on click
 */
import { precacheAndRoute, createHandlerBoundToURL, cleanupOutdatedCaches } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

self.skipWaiting();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// SPA navigation works offline; API and WebSocket paths are never served from the shell.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//, /^\/ws/] }));

// Only paths whose response is identical for every user are cached (never leaderboard/me/chat).
registerRoute(
  ({ url, request }) =>
    request.method === 'GET' &&
    url.origin === self.location.origin &&
    /^\/api\/matches(\/[^/]+(\/(balls|scorecard|summaries))?)?$/.test(url.pathname),
  new NetworkFirst({
    cacheName: 'kb-api',
    networkTimeoutSeconds: 4,
    plugins: [new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 7 * 24 * 3600 })],
  }),
);

self.addEventListener('push', (event) => {
  let data: { title?: string; body?: string; url?: string; tag?: string } = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    data = { title: 'Krikbuzz Live', body: event.data?.text() };
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? 'Krikbuzz Live', {
      body: data.body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.tag ?? 'krikbuzz',
      data: { url: data.url ?? '/match/demo' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data as { url?: string })?.url ?? '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const existing = wins.find((w) => new URL(w.url).pathname === url);
      return existing ? existing.focus() : self.clients.openWindow(url);
    }),
  );
});
