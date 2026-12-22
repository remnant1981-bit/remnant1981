/* 쿠폰 지갑 - IndexedDB 저장소 + 알림 점검. 화면(app.js)과 서비스워커(sw.js)가 같은 DB를 사용함.
 *
 * 저장소 구성(v2): coupons · loyalty · meta · images
 * 사진은 쿠폰 레코드에 넣지 않고 images(키 = 쿠폰 id)에 따로 둠. 목록·통계·알림은 사진 없이 읽으므로
 * 사진이 많아져도 앱 시작과 알림 점검이 느려지지 않음. 쿠폰 레코드에는 hasImage 표시만 남김. */
(function (root) {
  'use strict';

  const NAME = 'coupon-wallet';
  const VERSION = 2;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(NAME, VERSION);
      // 다른 탭·이전 서비스워커가 연결을 닫을 때까지 잠시 기다림. 끝내 안 풀리면 실패 처리
      let blockTimer = null;
      r.onblocked = () => { blockTimer = blockTimer || setTimeout(() => { dbp = null; reject(new Error('IndexedDB blocked')); }, 8000); };
      r.onupgradeneeded = e => {
        const db = r.result;
        if (e.oldVersion < 1) {
          db.createObjectStore('coupons', { keyPath: 'id' });
          db.createObjectStore('loyalty', { keyPath: 'id' });
          db.createObjectStore('meta');
        }
        if (e.oldVersion < 2) {
          // v1 → v2: 쿠폰 레코드 안의 사진을 images로 옮김. 버전 변경 트랜잭션 안이라 전부 되거나 전부 취소됨
          const images = db.createObjectStore('images');
          r.transaction.objectStore('coupons').openCursor().onsuccess = ev => {
            const cur = ev.target.result;
            if (!cur) return;
            const v = cur.value;
            if ('image' in v) {
              const img = typeof v.image === 'string' ? v.image : '';
              if (img) images.put(img, v.id);
              delete v.image;
              v.hasImage = !!img;
              cur.update(v);
            }
            cur.continue();
          };
        }
      };
      r.onsuccess = () => {
        clearTimeout(blockTimer);
        const db = r.result;
        db.onversionchange = () => { db.close(); dbp = null; };
        resolve(db);
      };
      r.onerror = () => { clearTimeout(blockTimer); dbp = null; reject(r.error); };
    });
    return dbp;
  }

  // work(tx, setResult): 트랜잭션이 완료(커밋)된 뒤에야 resolve → 저장 성공이 보장된 시점에만 true
  async function run(stores, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let result;
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('transaction aborted'));
      work(t, v => { result = v; });
    });
  }

  // 쿠폰 저장: 레코드에 image 키가 있으면 사진을 갱신(빈 값이면 삭제)하고, 없으면 사진은 그대로 둠
  function putCoupon(t, rec) {
    const o = { ...rec };
    if ('image' in o) {
      const img = typeof o.image === 'string' ? o.image : '';
      delete o.image;
      o.hasImage = !!img;
      if (img) t.objectStore('images').put(img, o.id); else t.objectStore('images').delete(o.id);
    }
    t.objectStore('coupons').put(o);
  }
  const delCoupon = (t, id) => { t.objectStore('coupons').delete(id); t.objectStore('images').delete(id); };

  // 목록·통계·알림용: 사진을 읽지 않음
  const loadAll = () => run(['coupons', 'loyalty', 'meta'], 'readonly', (t, out) => {
    const res = { coupons: [], loyalty: [], meta: { lastNotify: '', lastBackup: '' } };
    const c = t.objectStore('coupons').getAll(); c.onsuccess = () => { res.coupons = c.result; };
    const l = t.objectStore('loyalty').getAll(); l.onsuccess = () => { res.loyalty = l.result; };
    const n = t.objectStore('meta').get('lastNotify'); n.onsuccess = () => { res.meta.lastNotify = n.result || ''; };
    const b = t.objectStore('meta').get('lastBackup'); b.onsuccess = () => { res.meta.lastBackup = b.result || ''; };
    out(res);
  });

  const getImage = id => run(['images'], 'readonly', (t, out) => { const r = t.objectStore('images').get(id); r.onsuccess = () => out(r.result || ''); });

  // 백업용: 쿠폰에 사진을 다시 합쳐서 돌려줌 (백업 파일 형식은 v1과 동일하게 유지)
  async function exportAll() {
    const raw = await run(['coupons', 'loyalty', 'images'], 'readonly', (t, out) => {
      const res = { coupons: [], loyalty: [], imgs: new Map() };
      t.objectStore('images').openCursor().onsuccess = e => { const cur = e.target.result; if (cur) { res.imgs.set(cur.key, cur.value); cur.continue(); } };
      const l = t.objectStore('loyalty').getAll(); l.onsuccess = () => { res.loyalty = l.result; };
      const c = t.objectStore('coupons').getAll(); c.onsuccess = () => { res.coupons = c.result; };
      out(res);
    });
    return {
      coupons: raw.coupons.map(o => { const { hasImage, ...rest } = o; return { ...rest, image: raw.imgs.get(o.id) || '' }; }),
      loyalty: raw.loyalty
    };
  }

  const put = (store, obj) => (store === 'coupons'
    ? run(['coupons', 'images'], 'readwrite', t => putCoupon(t, obj))
    : run([store], 'readwrite', t => { t.objectStore(store).put(obj); }));
  const remove = (store, id) => (store === 'coupons'
    ? run(['coupons', 'images'], 'readwrite', t => delCoupon(t, id))
    : run([store], 'readwrite', t => { t.objectStore(store).delete(id); }));
  const clearAll = () => run(['coupons', 'loyalty', 'images'], 'readwrite', t => { ['coupons', 'loyalty', 'images'].forEach(s => t.objectStore(s).clear()); });
  // 쿠폰·적립 변경을 한 트랜잭션으로 묶음: 전부 성공하거나 전부 취소(중간 상태가 남지 않음)
  const batch = ({ putCoupons = [], putLoyalty = [], delCoupons = [], delLoyalty = [] }) =>
    run(['coupons', 'loyalty', 'images'], 'readwrite', t => {
      const l = t.objectStore('loyalty');
      delCoupons.forEach(id => delCoupon(t, id)); delLoyalty.forEach(id => l.delete(id));
      putCoupons.forEach(o => putCoupon(t, o)); putLoyalty.forEach(o => l.put(o));
    });
  const setMeta = (k, v) => run(['meta'], 'readwrite', t => { t.objectStore('meta').put(v, k); });
  const getMeta = k => run(['meta'], 'readonly', (t, out) => { const r = t.objectStore('meta').get(k); r.onsuccess = () => out(r.result); });
  // 여러 설정값을 한 번의 트랜잭션으로 읽음
  const getMetas = keys => run(['meta'], 'readonly', (t, out) => {
    const res = {};
    keys.forEach(k => { const r = t.objectStore('meta').get(k); r.onsuccess = () => { res[k] = r.result; }; });
    out(res);
  });

  const noticeBody = lines => lines.slice(0, 5).join('\n') + (lines.length > 5 ? `\n외 ${lines.length - 5}건` : '');
  // 알림 아이콘(icon-192.png, 833바이트)을 내장함: 서비스워커가 보내는 알림은 아이콘을 매번 네트워크에서 받으므로,
  // 파일 주소를 쓰면 망이 느릴 때 알림이 그만큼 늦고 오프라인에서는 아이콘 없이 뜸
  const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAIAAADdvvtQAAADCElEQVR4nO3cQW7TYBCAURexb29I79EuOQhH5AgsYIFUSKp+aWYsvXcCa/rldzyR+/D48u2Aj/oyfQGcm4BIBEQiIBIBkQiIREAkAiIREImASAREIiASAZEIiERAJAIiERCJgEgERCIgEgGRCIhEQCQCIhEQiYBIBEQiIBIBkQiIREAkAiIREImASAREIiASAZEIiERAJAIiERCJgEgERCIgEgGRCIhEQCQCIhEQiYBIBEQiIBIBkQiIREAkAiIREMnX6Qv44+f3H9OXcD5Pr8/Tl3A8PL58m70C6USzGQ3fwtTTzc5wMiD13MrgJMcCUs9tTc1zJiD1fIaRqXqMJxkI6FzHz9Pr84an5Xe6/2ydQCQCIhEQiYBIBEQiIJItv8avda6lw/05gUgERCKgK861ib4/AZEIiERAJAIiERCJgEhsoq+wib7MCUQy+WKhD/etDK46599MPZT0URtW5CtuYRsG8T9rf8pYclUrAjrWjOMs9oxrS0DHpqEst2pQiwI6lo1mp20j2hXQsW9AqywczrqAOBcBkazYA71lM/TWwvvX4QQiEhCJgK5Yu4leQkAkAiLZGJBHsH/aOZaNAXEiAiJZF9DOg3qJhcPZtYleOKCFVq0VFp1A6nmnVYPaEtCqoey3Z1wrAtozjhNZMjSv9Vzx+wvH8ksd/FY08Gbq8j/GGf090jvHtOIWxnkJiERAJAIiERCJ/w90hWfGy5xAJAIiERCJgK7wVsZlAiIREImASAREIiASm+grbKIvcwKRCIhEQCQDAVnsfp77z9YJRDITkEPoM4xMdewE0tBtTc1z8hamoVsZnOTwdyANdbMz3PLvXSx8P2DDx29LQJyUx3gSAZEIiERAJAIiERCJgEgERCIgEgGRCIhEQCQCIhEQiYBIBEQiIBIBkQiIREAkAiIREImASAREIiASAZEIiERAJAIiERCJgEgERCIgEgGRCIhEQCQCIhEQiYBIBEQiIBIBkQiIREAkAiIREImASAREIiASAZEIiERAJAIiERCJgEgERPIL91d3UR+qkqoAAAAASUVORK5CYII=';
  const noticeOpts = (body, extra) => ({ body, icon: ICON, badge: ICON, ...extra });

  // 하루 1회, 임박 항목이 있을 때만 알림. 화면과 백그라운드(periodicsync)가 같이 호출해도 tag로 합쳐짐
  // data: 호출하는 쪽이 이미 읽어 둔 데이터가 있으면 넘겨서 다시 읽지 않음
  async function checkAndNotify(reg, data) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    const t = root.CW.today();
    const last = data ? await getMeta('lastNotify') : undefined;
    data = data || await loadAll();
    if ((last !== undefined ? last : data.meta.lastNotify) === t) return false;
    const lines = root.CW.notifyLines(data, t);
    if (!lines.length) return false;
    await reg.showNotification('쿠폰 지갑', noticeOpts(noticeBody(lines), { tag: 'daily' }));
    await setMeta('lastNotify', t);
    return true;
  }

  // 서버 푸시 신호를 받았을 때: 서버는 "오늘 확인할 날"이라는 신호만 보내므로, 알림 문구는 기기 데이터로 만듦
  async function handlePush(reg) {
    const testAt = await getMeta('pushTestAt');
    if (testAt && Date.now() - testAt < 120000) {                 // 설정 화면의 "테스트 알림"
      await setMeta('pushTestAt', 0);
      return reg.showNotification('쿠폰 지갑', noticeOpts('✅ 서버 푸시가 연결되었음', { tag: 'push-test' }));
    }
    const t = root.CW.today();
    const lines = root.CW.notifyLines(await loadAll(), t);
    if (lines.length) {
      await reg.showNotification('쿠폰 지갑', noticeOpts(noticeBody(lines), { tag: 'daily' }));
      await setMeta('lastNotify', t);
      return;
    }
    // 푸시를 받으면 반드시 알림을 하나 보여야 하는 브라우저 규칙: 보낼 내용이 없으면 조용히 보였다가 곧 닫음
    await reg.showNotification('쿠폰 지갑', noticeOpts('오늘 확인할 항목이 없음', { tag: 'daily', silent: true }));
    await new Promise(r => setTimeout(r, 4000));
    (await reg.getNotifications({ tag: 'daily' })).forEach(n => n.close());
  }

  root.CWStore = { open, loadAll, exportAll, getImage, put, remove, batch, clearAll, setMeta, getMeta, getMetas, checkAndNotify, handlePush, ICON };
})(typeof self !== 'undefined' ? self : this);
