/*
 * Orcalis Assess service worker — installability, faster loads, offline exam media, and background delivery of saved answers.
 *
 * Hard rules for an exam platform:
 *  - The API is NEVER cached, with ONE exception: an exam's own pictures/audio/video (GET /api/attempts/<id>/media/<asset>) are
 *    kept so they still show if the connection drops mid-exam. They are fetched network-first (always fresh when online) and are
 *    deleted when the exam has been handed in (offlineStorage.cleanupAttempt). Everything else — exam delivery, answer sync,
 *    proctoring, submission — always goes straight to the network.
 *  - Only same-origin GETs for static files are cached.
 *  - Hashed build assets (/assets/*) are immutable → cache-first (fast repeat loads).
 *  - Page navigations are network-first (so a new deploy is picked up immediately),
 *    falling back to a cached shell only when fully offline.
 *
 * Background delivery: when a student's answers could not be sent (no internet), the page asks the browser for a "sync" and this
 * worker wakes up as soon as the internet is back — even if Oriole has been closed — and hands the saved answers in
 * (POST /api/deliver, using the per-exam delivery token kept next to the answers in IndexedDB). The same rules as
 * src/lib/delivery.ts, in plain JavaScript because a worker can't import the app's code.
 */
const CACHE = "orcalis-static-v2"; // v2: the new Oriole logo and app icons replace the cached ones
const EXAM_MEDIA_CACHE = "orcalis-exam-media-v1";
const SYNC_TAG = "orcalis-deliver";
const SHELL = ["/", "/index.html", "/icon-192.png", "/icon-512.png", "/shield.svg"];
const MEDIA_PATH = /^\/api\/attempts\/[^/]+\/media\/[^/]+$/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== EXAM_MEDIA_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** An exam's media: the network when it is there (and remember it), the saved copy when it is not. */
async function mediaNetworkFirst(req) {
  const cache = await caches.open(EXAM_MEDIA_CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req.url, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(req.url);
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Only same-origin GETs. Never the API (except an exam's own media), never non-GET — keep exam traffic live.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (MEDIA_PATH.test(url.pathname)) { event.respondWith(mediaNetworkFirst(req)); return; }
  if (url.pathname.startsWith("/api")) return;

  // Immutable hashed build assets → cache-first.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then((hit) =>
        hit || fetch(req).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        }),
      ),
    );
    return;
  }

  // Page navigations → network-first, cached shell as offline fallback.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("/index.html", copy));
          return res;
        })
        .catch(() => caches.match("/index.html")),
    );
  }
});

/* ───────────────────────── Background delivery of saved answers ───────────────────────── */

const DB_NAME = "orcalis_offline";
const CHUNK = 50;
// Older than this and the server can no longer take them (late answers: 3 days; the token: 5) — tidied away, not retried.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Hands in everything saved on this computer.
 *  store: { allAnswers(), allDeliveries(), markSynced(a), markRejected(a), clearAttempt(id) }
 *  post(body) -> { status, json }   (throws when the school's server can't be reached)
 * Returns { offline } — true when the server couldn't be reached, so the caller should try again later.
 */
async function deliverSaved(store, post, nowMs) {
  const now = nowMs === undefined ? Date.now() : nowMs;
  const answers = await store.allAnswers();
  const deliveries = await store.allDeliveries();
  const open = new Map();
  for (const a of answers) {
    if (a.synced || a.rejected) continue;
    if (!open.has(a.attemptId)) open.set(a.attemptId, []);
    open.get(a.attemptId).push(a);
  }
  const ids = new Set(open.keys());
  for (const d of deliveries) if (d.finishedAt) ids.add(d.attemptId);

  let offline = false;
  for (const attemptId of ids) {
    if (offline) break;
    const delivery = deliveries.find((d) => d.attemptId === attemptId);
    if (!delivery || !delivery.token) continue; // no token: the page delivers it (with the sign-in) next time it is open
    const list = open.get(attemptId) || [];

    const newest = Math.max(delivery.savedAt || 0, delivery.finishedAt || 0, ...list.map((a) => a.savedAt || 0));
    if (newest > 0 && now - newest > KEEP_MS) { await store.clearAttempt(attemptId); continue; }

    const send = async (batch, finish) => {
      let r;
      try {
        r = await post({ token: delivery.token, finish, answers: batch.map((a) => ({ questionId: a.questionId, value: a.value, savedAt: a.savedAt })) });
      } catch (e) { offline = true; return null; }
      if (r.status === 200 && r.json) return r.json;
      if (r.status >= 500 || r.status === 429) offline = true; // the server is struggling: try again later
      return null; // 401/404…: this delivery link can't be used; leave it
    };

    for (let i = 0; i < list.length && !offline; i += CHUNK) {
      const batch = list.slice(i, i + CHUNK);
      const resp = await send(batch, false);
      if (!resp) break;
      for (let j = 0; j < batch.length; j++) {
        const r = resp.results && resp.results[j];
        if (r && r.ok) await store.markSynced(batch[j]);
        else if (r && (r.status === 400 || r.status === 409)) await store.markRejected(batch[j]);
      }
    }
    if (offline) break;

    const remaining = (await store.allAnswers()).filter((a) => a.attemptId === attemptId && !a.synced && !a.rejected).length;
    if (remaining > 0) continue;

    const rejected = (await store.allAnswers()).filter((a) => a.attemptId === attemptId && a.rejected).length;
    const resp = await send([], !!delivery.finishedAt);
    const closed = !!resp && (resp.finished === true || resp.attemptStatus === "submitted");
    if (closed && rejected === 0) await store.clearAttempt(attemptId);
  }
  return { offline };
}

/** The real IndexedDB behind the page's offlineStorage.ts (same database and store names). Returns null if there is none. */
function openStore() {
  const wrap = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const open = () => new Promise((resolve) => {
    if (typeof indexedDB === "undefined") { resolve(null); return; }
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => { try { req.transaction.abort(); } catch (e) { /* nothing to undo */ } }; // it didn't exist: don't create it
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return open().then((db) => {
    if (!db) return null;
    // Never hold the database open against the page: if the app needs to upgrade it, let go straight away.
    db.onversionchange = () => db.close();
    const has = (name) => db.objectStoreNames.contains(name);
    const all = async (name) => (has(name) ? wrap(db.transaction(name).objectStore(name).getAll()) : []);
    const same = (cur, sent) => cur && cur.revision === sent.revision && cur.savedAt === sent.savedAt && cur.value === sent.value;
    const flag = async (sent, patch) => {
      const tx = db.transaction("answers", "readwrite");
      const cur = await wrap(tx.objectStore("answers").get(sent.id));
      if (same(cur, sent)) tx.objectStore("answers").put(Object.assign({}, cur, patch));
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    };
    return {
      close: () => db.close(),
      allAnswers: () => all("answers"),
      allDeliveries: () => all("delivery"),
      markSynced: (a) => flag(a, { synced: true }),
      markRejected: (a) => flag(a, { rejected: true }),
      async clearAttempt(attemptId) {
        for (const name of ["answers", "snapshots", "events", "geofence"]) {
          if (!has(name)) continue;
          const tx = db.transaction(name, "readwrite");
          const keys = await wrap(tx.objectStore(name).index("attemptId").getAllKeys(attemptId));
          for (const k of keys) tx.objectStore(name).delete(k);
          await new Promise((resolve) => { tx.oncomplete = resolve; tx.onerror = resolve; tx.onabort = resolve; });
        }
        for (const name of ["packages", "delivery", "meta"]) {
          if (!has(name)) continue;
          const tx = db.transaction(name, "readwrite");
          tx.objectStore(name).delete(attemptId);
          await new Promise((resolve) => { tx.oncomplete = resolve; tx.onerror = resolve; tx.onabort = resolve; });
        }
        try {
          const cache = await caches.open(EXAM_MEDIA_CACHE);
          for (const r of await cache.keys()) if (r.url.indexOf("/api/attempts/" + attemptId + "/media/") !== -1) await cache.delete(r);
        } catch (e) { /* nothing cached */ }
      },
    };
  }).catch(() => null);
}

async function runBackgroundDelivery() {
  const store = await openStore();
  if (!store) return;
  const post = async (body) => {
    const res = await fetch("/api/deliver", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  let offline = false;
  try { ({ offline } = await deliverSaved(store, post)); } finally { store.close(); }
  // Throwing tells the browser the job failed, so it tries again later (with backoff) instead of forgetting it.
  if (offline) throw new Error("The school's server could not be reached yet.");
}

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(runBackgroundDelivery());
});

// Lets the tests load this file and exercise the delivery rules on their own.
if (typeof module !== "undefined" && module.exports) module.exports = { deliverSaved };
