// Offline support: the app files are cached on first visit and served from the
// cache afterwards. Only this site's own files are handled; requests to Google
// (sign-in and Drive, only when connected) and Datafordeler (the offentlig
// vurdering lookup, only when asked) go straight to the network.
// Bump VERSION when any file below changes.
const VERSION = "finance-pocket-v28";
const FILES = [
  "./",
  "index.html",
  "css/styles.css",
  "js/app.js",
  "js/core.js",
  "js/csv.js",
  "js/ledger.js",
  "js/store.js",
  "js/demo.js",
  "js/sync.js",
  "js/mortgage.js",
  "js/drive.js",
  "js/lock.js",
  "js/period.js",
  "js/vurlookup.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  // cache: "reload" skips the browser's HTTP cache (GitHub Pages lets it keep files
  // for 10 minutes), so a new version never stores the previous version's files.
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// Network first for pages so updates arrive when online; cache first for the rest.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  // Only the app page itself replaces the cached copy, so opening privacy.html
  // cannot overwrite the offline app.
  const path = new URL(request.url).pathname;
  const isAppPage = path.endsWith("/") || path.endsWith("/index.html");
  if (request.mode === "navigate" && !isAppPage) return;
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put("index.html", copy));
          return response;
        })
        .catch(() => caches.match("index.html")),
    );
    return;
  }
  event.respondWith(caches.match(request, { ignoreSearch: true }).then((cached) => cached || fetch(request)));
});
