// 앱 파일을 기기에 저장해 오프라인에서도 실행되게 합니다.
// 파일을 고쳐 다시 배포했다면 아래 버전 숫자를 올려 주세요.
const V = 'zipmgr-v2';
const CORE = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const VENDOR = ['vendor/libarchive/libarchive.js', 'vendor/libarchive/worker-bundle.js', 'vendor/libarchive/libarchive.wasm'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(CORE);
    await Promise.allSettled(VENDOR.map(u => c.add(u))); // 추가 도구가 없으면 건너뜀
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(V), hit = await c.match(r, { ignoreSearch: true });
    const net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit }
    return (await net) || (r.mode === 'navigate' ? c.match('index.html') : Response.error());
  })());
});
