
const VERSION = '1.39.1-2026-12-24';
const CACHE = 'finanztracker-' + VERSION;
const DATEIEN = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './archivo.woff2'];
const NETZ_FRIST = 2500;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(DATEIEN.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const netz = vomNetz(e.request);
  e.waitUntil(netz.catch(() => {}));
  e.respondWith(antworten(e.request, netz));
});
async function vomNetz(rq) {
  const r = await fetch(rq, { cache: 'no-store' });
  if (!r.ok) return r;
  await r.clone().blob();
  try { await (await caches.open(CACHE)).put(rq, r.clone()); } catch (e) {}
  return r;
}
async function antworten(rq, netz) {
  let uhr;
  const frist = new Promise(res => { uhr = setTimeout(() => res(null), NETZ_FRIST); });
  try {
    let r = await Promise.race([netz, frist]);
    if (!r) {
      const c = await caches.match(rq) || (rq.mode === 'navigate' && await caches.match('./index.html'));
      if (c) return c;
      r = await netz;
    }

    return r.ok ? r : (await caches.match(rq)) || r;
  } catch (e) {
    return (await caches.match(rq)) || caches.match('./index.html');
  } finally { clearTimeout(uhr); }
}
function heuteIso() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function idbZugriff(modus, arbeit) {
  return new Promise(res => {
    let r;
    try { r = indexedDB.open('finanzapp_db'); } catch (e) { res(null); return; }
    r.onupgradeneeded = () => r.transaction.abort();
    r.onerror = r.onblocked = () => res(null);
    r.onsuccess = () => {
      const db = r.result; db.onversionchange = () => db.close();
      if (!db.objectStoreNames.contains('h')) { db.close(); res(null); return; }
      const tx = db.transaction('h', modus), out = {};
      arbeit(tx.objectStore('h'), out);
      tx.oncomplete = () => { db.close(); res(out); };
      tx.onerror = tx.onabort = () => { db.close(); res(null); };
    };
  });
}
async function erinnern() {
  const d = await idbZugriff('readonly', (st, out) => {
    ['erinnerung', 'erinnerung_gemeldet', 'erinnerung_topf', 'erinnerung_topfleer', 'erinnerung_kuend'].forEach(k => { const q = st.get(k); q.onsuccess = () => { out[k] = q.result; }; });
  });
  const t = d && d.erinnerung;
  if (!t || !t.ein) return;
  const heute = heuteIso();
  await topfMelden(t, d.erinnerung_topf || [], heute);
  await topfLeerMelden(t, d.erinnerung_topfleer || []);
  await kuendMelden(t, d.erinnerung_kuend || [], heute);
  const n = (t.offen || 0) + (t.kommend || []).filter(x => x <= heute).length;
  const g = d.erinnerung_gemeldet;
  if (n <= 0 || (g && g.tag === heute && n <= g.n)) return;
  await self.registration.showNotification(n === 1 ? '1 Dauerauftrag fällig' : n + ' Daueraufträge fällig',
    { body: 'Zum Verbuchen tippen.', tag: 'faellig', icon: 'icon-192.png' });
  await idbZugriff('readwrite', st => st.put({ tag: heute, n }, 'erinnerung_gemeldet'));
}
async function topfMelden(t, gemeldet, heute) {
  const voll = (t.toepfe || []).filter(x => x.ab <= heute).map(x => x.id + '|' + x.ab);
  const neu = voll.filter(k => gemeldet.indexOf(k) < 0);
  if (neu.length) await self.registration.showNotification(neu.length === 1 ? 'Topf am Ziel' : neu.length + ' Töpfe am Ziel',
    { body: 'Dauerauftrag pausieren. Zum Ansehen tippen.', tag: 'topf', icon: 'icon-192.png' });
  if (JSON.stringify(voll) !== JSON.stringify(gemeldet)) await idbZugriff('readwrite', st => st.put(voll, 'erinnerung_topf'));
}
async function topfLeerMelden(t, gemeldet) {
  const leer = (t.leer || []).map(x => x.id + '|' + x.ab);
  const neu = leer.filter(k => gemeldet.indexOf(k) < 0);
  if (neu.length) await self.registration.showNotification(neu.length === 1 ? 'Topf unter Ziel' : neu.length + ' Töpfe unter Ziel',
    { body: 'Dauerauftrag wieder aufnehmen. Zum Ansehen tippen.', tag: 'topfleer', icon: 'icon-192.png' });
  if (JSON.stringify(leer) !== JSON.stringify(gemeldet)) await idbZugriff('readwrite', st => st.put(leer, 'erinnerung_topfleer'));
}
async function kuendMelden(t, gemeldet, heute) {
  const offen = (t.kuend || []).filter(x => x.ab <= heute && x.bis >= heute);
  const keys = offen.map(x => x.id + '|' + x.bis);
  const neu = offen.filter(x => gemeldet.indexOf(x.id + '|' + x.bis) < 0);
  if (neu.length) {
    const b = neu.map(x => x.bis).sort()[0];
    await self.registration.showNotification(neu.length === 1 ? 'Kündigungsfrist läuft ab' : neu.length + ' Kündigungsfristen laufen ab',
      { body: 'Kündigen bis ' + b.slice(8, 10) + '.' + b.slice(5, 7) + '. Zum Ansehen tippen.', tag: 'kuend', icon: 'icon-192.png' });
  }
  if (JSON.stringify(keys) !== JSON.stringify(gemeldet)) await idbZugriff('readwrite', st => st.put(keys, 'erinnerung_kuend'));
}
self.addEventListener('periodicsync', e => { if (e.tag === 'faellig') e.waitUntil(erinnern()); });
self.addEventListener('notificationclick', e => {
  e.notification.close();

  const ziel = { topf: 'konten', topfleer: 'konten', kuend: 'abos' }[e.notification.tag] || null;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => 'focus' in x);
    if (!c) return self.clients.openWindow(ziel ? './#' + ziel : './');
    if (ziel && c.postMessage) c.postMessage({ zeige: ziel });
    return c.focus();
  }));
});
