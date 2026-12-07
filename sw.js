// sw.js — Recall service worker
// App-shell caching so the app launches offline. Never caches /api/* (those
// always need the network) or Supabase requests. Static assets: stale-while-
// revalidate. Navigations: network-first, falling back to the cached shell.
const VERSION = "recall-v86";
const CORE = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "store.js",
  "local.js",
  "supabase.js",
  "ai.js",
  "quiz-logic.js",
  "ai-config.js",
  "drive-config.js",
  "push-config.js",
  "utils.js",
  "gamify.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

// ── Web Push (daily review reminders) ────────────────────────────────────────
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch {}
  const title = data.title || "Recall";
  const body = data.body || "Time for your daily review 📅";
  e.waitUntil(self.registration.showNotification(title, {
    body,
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: "recall-review",     // replace an earlier reminder instead of stacking
    data: { url: data.url || "./" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
      for (const c of cs) { if ("focus" in c) { try { c.navigate(url); } catch {} return c.focus(); } }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // API + Supabase + Google (Drive/Picker/auth) + reader service: always network, never cache.
  if (url.pathname.startsWith("/api/") || url.hostname.endsWith("supabase.co")
      || url.hostname.endsWith("googleapis.com") || url.hostname.endsWith("google.com") || url.hostname.endsWith("gstatic.com")
      || url.hostname.endsWith("jina.ai")) return;

  // Navigations: network first, fall back to the cached shell (offline launch).
  if (request.mode === "navigate") {
    e.respondWith(
      fetch(request).catch(() => caches.match("index.html").then((r) => r || caches.match("./")))
    );
    return;
  }

  // Same-origin app files: network-first (always get the latest when online),
  // fall back to cache only when offline. Prevents users getting stuck on an old build.
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(VERSION).then((c) => c.put(request, copy));
          }
          return resp;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Cross-origin (fonts, CDN modules): cache-first, fall back to network.
  e.respondWith(
    caches.match(request).then((cached) =>
      cached ||
      fetch(request)
        .then((resp) => {
          if (resp && (resp.status === 200 || resp.type === "opaque")) {
            const copy = resp.clone();
            caches.open(VERSION).then((c) => c.put(request, copy));
          }
          return resp;
        })
        .catch(() => cached)
    )
  );
});
