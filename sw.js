'use strict';
/**
 * LocalBatch Vault v2.0.0 — Allow-Listed, SHA-256 Versioned Offline Service Worker
 * Caches ONLY public static application assets; NEVER caches user-selected images or generated Blobs.
 */
const CACHE_PREFIX = 'LocalBatchVault:' + self.registration.scope + ':';
const CACHE_NAME = CACHE_PREFIX + '33578654455a01ee';
const PUBLIC_ASSETS = [
  "index.html",
  "zh-index.html",
  "exif-cleaner.html",
  "zh-exif-cleaner.html",
  "receipt-a4-pdf.html",
  "zh-receipt-a4-pdf.html",
  "guide.html",
  "zh-guide.html",
  "privacy.html",
  "zh-privacy.html",
  "extensions/snapexporter-privacy.html",
  "extensions/zh-snapexporter-privacy.html",
  "extensions/aidocflow-privacy.html",
  "extensions/zh-aidocflow-privacy.html",
  "css/styles.css",
  "assets/logo.svg",
  "assets/folder.svg",
  "assets/hero-vault.svg",
  "js/config.js",
  "js/common.js",
  "js/routes.js",
  "js/public-key.js",
  "js/license.js",
  "js/exif-parser.js",
  "js/zip-builder.js",
  "js/pdf-builder.js",
  "js/demo-samples.js",
  "js/app.js",
  "js/ads.js"
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(
      PUBLIC_ASSETS.map((relPath) => new Request(new URL(relPath, self.registration.scope), { cache: 'reload' }))
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) {
        await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (!reqUrl.href.startsWith(self.registration.scope)) return;

  const scopePath = new URL(self.registration.scope).pathname;
  let relPath = reqUrl.pathname.slice(scopePath.length) || 'index.html';
  if (relPath.endsWith('/')) relPath += 'index.html';
  if (!PUBLIC_ASSETS.includes(relPath) && PUBLIC_ASSETS.includes(relPath + '.html')) {
    relPath += '.html';
  }
  if (PUBLIC_ASSETS.includes(relPath)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => (await cache.match(new URL(relPath, self.registration.scope))) || fetch(event.request))
    );
  }
});
