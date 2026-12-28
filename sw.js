// PDF編集：電波がなくても開けるようにする
const SHELL = 'pdfhen-v4';
const CORE = ['./', './index.html', './app.js', './save.js', './stamps.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png',
  './lib/pdf.min.mjs', './lib/pdf.worker.min.mjs', './lib/pdf-lib.min.js', './lib/fontkit.umd.min.js', './lib/Sortable.min.js', './lib/jszip.min.js',
  './fonts/MPLUS1p-Regular.ttf'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pdfhen-') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url); if (u.origin !== location.origin) return;
  // 文字の部品・cMap・wasm：一度取ったら保存した物を使う
  if (/\/(cmaps|wasm|fonts|lib)\//.test(u.pathname)) {
    e.respondWith(caches.open(SHELL).then(c => c.match(r, { ignoreSearch: true }).then(m => m || fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }))));
    return;
  }
  // アプリ本体：つながる時は最新、つながらない時は保存した物
  e.respondWith(fetch(r.url, { cache: 'no-cache' }).then(res => { if (res.ok) { const cp = res.clone(); caches.open(SHELL).then(c => c.put(r, cp)); } return res; })
    .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('./'))));
});
