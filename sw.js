// Khatam service worker — makes the app open instantly and work offline.
// Pages: network first (always fresh), fall back to cache when offline.
// Scripts/styles/icons: serve from cache, refresh in background.
// Supabase data calls are never cached — counts must always be live.
var VERSION = "khatam-v3";
var SHELL = [
  "./", "index.html", "landing.html", "dashboard.html", "recite.html", "totals.html",
  "ring.html", "arafat-dua.html", "login.html", "register.html", "reset.html",
  "daily-reading.html", "account.html", "privacy.html", "terms.html", "support.html",
  "styles.css", "app.js", "nav.js", "config.js", "khatam-db.js", "pwa.js", "ble-native.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (c) {
      // add individually so one missing file doesn't break install
      return Promise.all(SHELL.map(function (u) { return c.add(u).catch(function () {}); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);

  // Never cache live data: counts, sign-in and settings must always come from the server
  if (url.pathname.indexOf("/api/") === 0 && url.pathname.indexOf("/api/img/") !== 0) return;
  if (url.hostname.endsWith(".workers.dev") && url.origin !== self.location.origin) return;

  var sameOrigin = url.origin === self.location.origin;
  var isCdn = url.hostname === "cdn.jsdelivr.net" || url.hostname === "cdnjs.cloudflare.com" || url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (!sameOrigin && !isCdn) return;

  if (req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html")) {
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(VERSION).then(function (c) { c.put(req, copy); });
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match("index.html");
        });
      })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && (res.ok || res.type === "opaque")) {
          var copy = res.clone();
          caches.open(VERSION).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
