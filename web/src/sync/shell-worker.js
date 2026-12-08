const app = new URL("./", self.location.href);
const shell = new URL("index.html", app);
const files = [shell.href, ...assets.map((asset) => new URL(asset, app).href)];
// Fetch font subsets as the document needs their glyphs.
const shellFiles = files.filter((href) => !href.endsWith(".woff2"));
const prefix = "klac-app-shell-";
const contents = prefix + build;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(contents).then((cache) => cache.addAll(shellFiles)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith(prefix) && key !== contents).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== app.origin) return;
  if (event.request.mode === "navigate" && (url.pathname === app.pathname || url.pathname === shell.pathname)) {
    event.respondWith(fetch(event.request).catch(async () => (
      await (await caches.open(contents)).match(shell.href) ?? Response.error()
    )));
  } else if (files.includes(url.href)) {
    event.respondWith(caches.open(contents).then(async (cache) => {
      const hit = await cache.match(url.href);
      if (hit) return hit;
      const response = await fetch(event.request);
      if (response.ok && url.pathname.endsWith(".woff2")) {
        await cache.put(url.href, response.clone()).catch(() => {});
      }
      return response;
    }));
  }
});
