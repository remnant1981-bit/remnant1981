importScripts('logic.js', 'store.js');

const CACHE = 'coupon-wallet-shell';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'logic.js', 'store.js', 'scan.js', 'push.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const REFRESH_GAP = 60000;

self.addEventListener('install', e => {
  // HTTP 캐시를 거치지 않고 새로 받아 둠
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('coupon-wallet-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 캐시에 있는 파일을 서버와 비교해, 바뀐 게 있으면 "전부 받은 뒤에" 한꺼번에 교체함(새·옛 파일이 섞이지 않게).
// 교체가 끝나면 열려 있는 화면에 알림. 화면은 다음 실행(또는 "지금 적용")부터 새 버전을 씀
let refreshing = null, lastRefresh = 0;
const sameBytes = (a, b) => {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
};
function refreshShell() {
  if (refreshing) return refreshing;
  if (Date.now() - lastRefresh < REFRESH_GAP) return Promise.resolve();
  refreshing = (async () => {
    try {
      const cache = await caches.open(CACHE);
      const keys = await cache.keys();
      const fresh = await Promise.all(keys.map(async k => {
        const res = await fetch(k.url, { cache: 'no-cache' });
        if (!res.ok || res.type !== 'basic') throw new Error(`refresh ${res.status}`);
        return [k, res];
      }));
      let changed = false;
      for (const [k, res] of fresh) {
        const old = await cache.match(k);
        if (!old || !sameBytes(await res.clone().arrayBuffer(), await old.arrayBuffer())) { changed = true; break; }
      }
      if (!changed) return;
      await Promise.all(fresh.map(([k, res]) => cache.put(k, res)));
      (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage({ type: 'update-ready' }));
    } catch (e) { /* 오프라인·일시 오류: 기존 캐시를 그대로 쓰고 다음에 다시 확인 */ }
    finally { lastRefresh = Date.now(); refreshing = null; }
  })();
  return refreshing;
}

// 공유하기(Web Share Target)로 들어온 사진·글을 IndexedDB에 보관하고 앱으로 넘김 (앱이 열리면 꺼내 씀)
const SHARE_URL = new URL('share-target', self.registration.scope);
const shareRedirect = state => Response.redirect(new URL(`./?share=${state}`, self.registration.scope).href, 303);

async function handleShare(req) {
  try {
    if (!CW.shareOriginAllowed(req.headers.get('sec-fetch-site'))) return shareRedirect('blocked');
    const fd = await req.formData();
    const images = CW.pickShareImages(fd.getAll('image'));
    const text = [fd.get('title'), fd.get('text'), fd.get('url')].map(v => (typeof v === 'string' ? v.trim() : '')).filter(Boolean).join('\n').slice(0, 1000);
    if (!images.length && !text) return shareRedirect('none');
    const prev = (await CWStore.getMeta('pendingShare')) || { items: [], text: '' };
    const items = prev.items.concat(images.map(f => ({ name: f.name || 'shared', type: f.type, blob: f }))).slice(-20);
    await CWStore.setMeta('pendingShare', { items, text: text || prev.text || '', at: Date.now() });
    return shareRedirect(images.length ? 'image' : 'text');
  } catch (e) {
    return shareRedirect('error');
  }
}

// 캐시 우선: 저장된 파일로 즉시 띄우고(망 상태와 무관), 화면을 열 때마다 뒤에서 새 버전을 확인함
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === location.origin && url.pathname === SHARE_URL.pathname) {
    e.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // 같은 사이트의 다른 앱(예: /rnd-budget/)은 건드리지 않음: 캐시하지 않고, 오프라인 대체 화면도 보여주지 않음
  if (!CW.isOwnPath(url.pathname, new URL(self.registration.scope).pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const nav = req.mode === 'navigate';
    const hit = (await cache.match(req, { ignoreSearch: true })) || (nav ? await cache.match('index.html') : undefined);
    if (hit) {
      if (nav) e.waitUntil(refreshShell());
      return hit;
    }
    // 캐시에 없는 파일(처음 쓰는 SDK 등): 받아서 저장해 두고 다음부터는 캐시에서
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  })());
});

// 백그라운드 점검: 설치된 PWA에서 크롬이 허용하는 주기(보통 하루 1회 안팎, 보장되지 않음)로 호출됨
self.addEventListener('periodicsync', e => {
  if (e.tag === 'expiry-check') e.waitUntil(CWStore.checkAndNotify(self.registration).catch(() => {}));
});

// 서버 푸시(내용 없는 신호): 기기 데이터로 알림을 만듦
self.addEventListener('push', e => {
  e.waitUntil(CWStore.handlePush(self.registration).catch(() =>
    self.registration.showNotification('쿠폰 지갑', { body: '확인할 쿠폰이 있는지 앱을 열어 보세요', icon: CWStore.ICON, tag: 'daily' })));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(list => (list[0] ? list[0].focus() : self.clients.openWindow('./')))
  );
});
