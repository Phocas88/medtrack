const offlinePage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Invexiqs WMS · Connection unavailable</title>
  <style>
    body { margin: 8vh auto; max-width: 32rem; padding: 1rem; color: #2d183e; font: 1rem/1.6 system-ui, sans-serif; }
    a { color: #5a2d7c; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>Connection unavailable</h1>
    <p>Invexiqs WMS needs an internet connection to load your warehouse workspace. Reconnect and try again.</p>
    <p><a href="/dashboard">Open your workspace</a></p>
  </main>
</body>
</html>`;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate' || new URL(request.url).origin !== self.location.origin) return;

  // Warehouse pages and account data always come from the server.
  event.respondWith(fetch(request).catch(() => new Response(offlinePage, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});
