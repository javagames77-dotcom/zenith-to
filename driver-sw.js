// Зеніт-Авто.облік — Водій: офлайн-оболонка PWA.
// Сторінка — спершу з мережі (щоб оновлення приходили одразу), без звʼязку — з кешу.
// Бібліотеки й шрифти з CDN — з кешу. Запити до сервера (webhook) і тайли карти не кешуються.
const CACHE = 'zm-driver-m16';
const SHELL = ['driver.html', 'driver.webmanifest', 'driver-icon-192.png', 'driver-icon-512.png'];
const CDN = ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
             'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(SHELL);
    await Promise.all(CDN.map(u => fetch(u, { mode: 'no-cors' }).then(r => c.put(u, r)).catch(() => {})));
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('zm-driver-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;                                         // API — завжди мережа
  if (/\/webhook\//.test(u.pathname) || /basemaps\.cartocdn\.com|arcgisonline\.com|router\.project-osrm\.org/.test(u.host)) return;
  if (u.origin === location.origin) {                                     // сторінка й іконки: мережа → кеш
    e.respondWith(fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r, cp)); } return res; })
      .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('driver.html'))));
    return;
  }
  if (/unpkg\.com|cdn\.jsdelivr\.net|fonts\.(googleapis|gstatic)\.com/.test(u.host)) {   // бібліотеки й шрифти: кеш → мережа
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r, cp)); return res; })));
  }
});
