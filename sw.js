// オフラインでも画面を開けるよう、アプリ本体をキャッシュする
const CACHE = 'receipt-app-v12';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'icon.svg',
  'js/app.js', 'js/db.js', 'js/localdb.js', 'js/supabase.js', 'js/claude.js', 'js/categories.js', 'js/skins.js', 'js/home-notes.js', 'js/review.js', 'js/meals.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// ネット優先、つながらないときはキャッシュ（Supabase・API の通信はキャッシュしない）
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const host = new URL(req.url).hostname;
  if (req.method !== 'GET' || host.endsWith('supabase.co') || host === 'api.anthropic.com') return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req))
  );
});
