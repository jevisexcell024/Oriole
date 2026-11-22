/**
 * Offline Storage Manager
 *
 * Uses IndexedDB for durable storage of exam data when offline or on poor connections.
 * Provides automatic sync when connectivity returns, with conflict resolution
 * and progress preservation across browser crashes/reloads.
 *
 * Storage hierarchy:
 * - IndexedDB (primary): Large capacity, survives browser restart
 * - localStorage (fallback): Smaller but more compatible
 * - Memory (last resort): Lost on page close but works everywhere
 */

import { openDB, type IDBPDatabase } from "idb";

const DB_NAME = "orcalis_offline";
// Version 2 adds the saved copy of the exam ("packages") and the small "delivery" record (see the section further down). The
// background sender in public/sw.js reads this same database, so the names here and there must stay in step.
const DB_VERSION = 2;

/** The cache that holds an exam's pictures, audio and video so they still show when the internet is down (see public/sw.js). */
export const EXAM_MEDIA_CACHE = "orcalis-exam-media-v1";

// Store names
const STORES = {
  ANSWERS: "answers",
  SNAPSHOTS: "snapshots",
  EVENTS: "events",
  GEOFENCE: "geofence",
  META: "meta",
  PACKAGES: "packages",
  DELIVERY: "delivery",
} as const;

export interface StoredAnswer {
  id: string; // `${attemptId}:${questionId}`
  attemptId: string;
  questionId: string;
  value: string;
  savedAt: number;
  synced: boolean;
  revision?: string;
  /** The server refused this answer for good (for example it was written after time ran out). It stays on the computer only so
   *  the student can be told; it is no longer retried. */
  rejected?: boolean;
}

export interface StoredSnapshot {
  id: string;
  attemptId: string;
  image: string;
  capturedAt: number;
  synced: boolean;
}

export interface StoredEvent {
  id: string;
  attemptId: string;
  type: string;
  severity: "info" | "warning" | "high";
  message: string;
  at: number;
  synced: boolean;
}

export interface StoredGeofence {
  id: string;
  attemptId: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  deviceId: string | null;
  clientError?: string;
  at: number;
  synced: boolean;
}

export interface AttemptMeta {
  attemptId: string;
  examTitle: string;
  startedAt: number;
  lastActivity: number;
  unsyncedCount: number;
}

type StoreValue = StoredAnswer | StoredSnapshot | StoredEvent | StoredGeofence | AttemptMeta;

let dbPromise: Promise<IDBPDatabase | null> | null = null;
let dbAvailable = true;

/**
 * Initialize or get the IndexedDB connection.
 */
async function getDb(): Promise<IDBPDatabase | null> {
  if (!dbAvailable) return null;

  if (!dbPromise) {
    dbPromise = Promise.resolve().then(() => openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        // Answers store - keyed by attemptId:questionId
        if (!db.objectStoreNames.contains(STORES.ANSWERS)) {
          const answersStore = db.createObjectStore(STORES.ANSWERS, { keyPath: "id" });
          answersStore.createIndex("attemptId", "attemptId");
          answersStore.createIndex("synced", "synced");
        }

        // Snapshots store
        if (!db.objectStoreNames.contains(STORES.SNAPSHOTS)) {
          const snapshotsStore = db.createObjectStore(STORES.SNAPSHOTS, { keyPath: "id" });
          snapshotsStore.createIndex("attemptId", "attemptId");
          snapshotsStore.createIndex("synced", "synced");
        }

        // Events store
        if (!db.objectStoreNames.contains(STORES.EVENTS)) {
          const eventsStore = db.createObjectStore(STORES.EVENTS, { keyPath: "id" });
          eventsStore.createIndex("attemptId", "attemptId");
          eventsStore.createIndex("synced", "synced");
        }

        // Geofence pings store
        if (!db.objectStoreNames.contains(STORES.GEOFENCE)) {
          const geoStore = db.createObjectStore(STORES.GEOFENCE, { keyPath: "id" });
          geoStore.createIndex("attemptId", "attemptId");
          geoStore.createIndex("synced", "synced");
        }

        // Attempt metadata store
        if (!db.objectStoreNames.contains(STORES.META)) {
          db.createObjectStore(STORES.META, { keyPath: "attemptId" });
        }

        // The whole exam as it was served (questions, deadline…), so it can reopen without internet
        if (!db.objectStoreNames.contains(STORES.PACKAGES)) {
          db.createObjectStore(STORES.PACKAGES, { keyPath: "attemptId" });
        }

        // Small record per attempt: the delivery token and whether the student finished
        if (!db.objectStoreNames.contains(STORES.DELIVERY)) {
          db.createObjectStore(STORES.DELIVERY, { keyPath: "attemptId" });
        }
      },
    })).catch((err) => {
      console.warn("IndexedDB unavailable, falling back to localStorage:", err);
      dbAvailable = false;
      return null;
    });
  }

  return dbPromise;
}

/**
 * Generate a unique ID for stored items.
 */
function generateId(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// ==================== ANSWERS ====================

/**
 * Save an answer to offline storage.
 */
export async function saveAnswer(
  attemptId: string,
  questionId: string,
  value: string,
  savedAt: number = Date.now()
): Promise<void> {
  const answer: StoredAnswer = {
    id: `${attemptId}:${questionId}`,
    attemptId,
    questionId,
    value,
    savedAt,
    revision: generateId(), // tells two saves apart even if they carry the same time
    synced: false,
  };

  const db = await getDb();
  if (db) {
    await db.put(STORES.ANSWERS, answer);
  } else {
    // Fallback to localStorage
    const key = `orcalis_answer_${attemptId}:${questionId}`;
    try {
      localStorage.setItem(key, JSON.stringify(answer));
    } catch { /* storage full */ }
  }

  await updateAttemptMeta(attemptId);
}

/**
 * Get all unsynced answers for an attempt.
 */
export async function getUnsyncedAnswers(attemptId: string): Promise<StoredAnswer[]> {
  const db = await getDb();
  if (db) {
    const all = await db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId);
    return all.filter((a) => !a.synced && !a.rejected);
  }

  // Fallback: scan localStorage
  const answers: StoredAnswer[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(`orcalis_answer_${attemptId}:`)) {
      try {
        const answer = JSON.parse(localStorage.getItem(key) || "");
        if (!answer.synced && !answer.rejected) answers.push(answer);
      } catch { /* ignore corrupt entries */ }
    }
  }
  return answers;
}

/** The answers of an attempt that the server refused for good (see StoredAnswer.rejected). */
export async function getRejectedAnswers(attemptId: string): Promise<StoredAnswer[]> {
  const db = await getDb();
  if (db) return (await db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId)).filter((a) => a.rejected);
  const out: StoredAnswer[] = [];
  if (typeof localStorage === "undefined") return out;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(`orcalis_answer_${attemptId}:`)) {
      const a = lsGet<StoredAnswer>(key);
      if (a?.rejected) out.push(a);
    }
  }
  return out;
}

/** Marks an answer as refused for good — only if it is still the copy that was sent (see markAnswerSynced). */
export async function markAnswerRejected(sent: StoredAnswer): Promise<void> {
  const matches = (current: StoredAnswer | undefined | null): current is StoredAnswer =>
    !!current && current.revision === sent.revision && current.savedAt === sent.savedAt && current.value === sent.value;
  const db = await getDb();
  if (db) {
    const tx = db.transaction(STORES.ANSWERS, "readwrite");
    const current = await tx.store.get(sent.id);
    if (matches(current)) await tx.store.put({ ...current, rejected: true });
    await tx.done;
  } else {
    const key = `orcalis_answer_${sent.id}`;
    const current = lsGet<StoredAnswer>(key);
    if (matches(current)) lsSet(key, { ...current, rejected: true });
  }
}

/**
 * Mark an answer as synced. Pass the copy that was actually sent: if the student has changed the answer since, the stored one is
 * newer than what went up, so it is left unsynced and goes up on the next round. The check and the write happen in one
 * transaction, so a newer save can't slip in between them.
 */
export async function markAnswerSynced(sent: StoredAnswer): Promise<void> {
  const matches = (current: StoredAnswer | undefined): current is StoredAnswer =>
    !!current && current.revision === sent.revision && current.savedAt === sent.savedAt && current.value === sent.value;
  const db = await getDb();
  if (db) {
    const tx = db.transaction(STORES.ANSWERS, "readwrite");
    const current = await tx.store.get(sent.id);
    if (matches(current)) await tx.store.put({ ...current, synced: true });
    await tx.done;
  } else {
    const key = `orcalis_answer_${sent.id}`;
    try {
      const current = JSON.parse(localStorage.getItem(key) || "null");
      if (matches(current)) localStorage.setItem(key, JSON.stringify({ ...current, synced: true }));
    } catch { /* ignore invalid storage entries */ }
  }
}

/**
 * Get all answers for an attempt (for recovery/display).
 */
export async function getAllAnswers(attemptId: string): Promise<StoredAnswer[]> {
  const db = await getDb();
  if (db) {
    return db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId);
  }

  const answers: StoredAnswer[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(`orcalis_answer_${attemptId}:`)) {
      try {
        answers.push(JSON.parse(localStorage.getItem(key) || ""));
      } catch { /* ignore */ }
    }
  }
  return answers;
}

// ==================== SNAPSHOTS ====================

/**
 * Save a snapshot to offline storage.
 * Snapshots are large, so we limit how many we store offline.
 */
export async function saveSnapshot(
  attemptId: string,
  image: string
): Promise<void> {
  const snapshot: StoredSnapshot = {
    id: generateId(),
    attemptId,
    image,
    capturedAt: Date.now(),
    synced: false,
  };

  const db = await getDb();
  if (db) {
    // Keep only last 10 unsynced snapshots per attempt to manage storage
    const existing = await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId);
    const unsynced = existing.filter((s) => !s.synced);
    if (unsynced.length >= 10) {
      // Remove oldest unsynced
      unsynced.sort((a, b) => a.capturedAt - b.capturedAt);
      await db.delete(STORES.SNAPSHOTS, unsynced[0].id);
    }
    await db.put(STORES.SNAPSHOTS, snapshot);
  }
  // Don't use localStorage for snapshots - too large

  await updateAttemptMeta(attemptId);
}

/**
 * Get all unsynced snapshots for an attempt.
 */
export async function getUnsyncedSnapshots(attemptId: string): Promise<StoredSnapshot[]> {
  const db = await getDb();
  if (!db) return [];

  const all = await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId);
  return all.filter((s) => !s.synced).sort((a, b) => a.capturedAt - b.capturedAt);
}

/**
 * Mark a snapshot as synced.
 */
export async function markSnapshotSynced(id: string): Promise<void> {
  const db = await getDb();
  if (db) {
    const snapshot = await db.get(STORES.SNAPSHOTS, id);
    if (snapshot) {
      snapshot.synced = true;
      await db.put(STORES.SNAPSHOTS, snapshot);
    }
  }
}

/**
 * Delete synced snapshots to free up space.
 */
export async function cleanupSyncedSnapshots(attemptId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;

  const all = await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId);
  for (const snapshot of all) {
    if (snapshot.synced) {
      await db.delete(STORES.SNAPSHOTS, snapshot.id);
    }
  }
}

// ==================== EVENTS ====================

/**
 * Save a proctor event to offline storage.
 */
export async function saveEvent(
  attemptId: string,
  type: string,
  severity: "info" | "warning" | "high",
  message: string
): Promise<void> {
  const event: StoredEvent = {
    id: generateId(),
    attemptId,
    type,
    severity,
    message,
    at: Date.now(),
    synced: false,
  };

  const db = await getDb();
  if (db) {
    await db.put(STORES.EVENTS, event);
  } else {
    // Fallback to localStorage with a queue
    const key = `orcalis_events_${attemptId}`;
    try {
      const existing = JSON.parse(localStorage.getItem(key) || "[]");
      existing.push(event);
      // Keep last 50 events
      if (existing.length > 50) existing.shift();
      localStorage.setItem(key, JSON.stringify(existing));
    } catch { /* storage full */ }
  }

  await updateAttemptMeta(attemptId);
}

/**
 * Get all unsynced events for an attempt.
 */
export async function getUnsyncedEvents(attemptId: string): Promise<StoredEvent[]> {
  const db = await getDb();
  if (db) {
    const all = await db.getAllFromIndex(STORES.EVENTS, "attemptId", attemptId);
    return all.filter((e) => !e.synced).sort((a, b) => a.at - b.at);
  }

  // Fallback
  const key = `orcalis_events_${attemptId}`;
  try {
    const events = JSON.parse(localStorage.getItem(key) || "[]");
    return events.filter((e: StoredEvent) => !e.synced);
  } catch {
    return [];
  }
}

/**
 * Mark events as synced.
 */
export async function markEventsSynced(ids: string[]): Promise<void> {
  const db = await getDb();
  if (db) {
    for (const id of ids) {
      const event = await db.get(STORES.EVENTS, id);
      if (event) {
        event.synced = true;
        await db.put(STORES.EVENTS, event);
      }
    }
  }
}

// ==================== GEOFENCE ====================

/**
 * Save a geofence ping to offline storage.
 */
export async function saveGeofencePing(
  attemptId: string,
  data: { lat: number; lng: number; accuracy: number | null; deviceId: string | null; clientError?: string }
): Promise<void> {
  const ping: StoredGeofence = {
    id: generateId(),
    attemptId,
    ...data,
    at: Date.now(),
    synced: false,
  };

  const db = await getDb();
  if (db) {
    // Keep only last 20 unsynced pings
    const existing = await db.getAllFromIndex(STORES.GEOFENCE, "attemptId", attemptId);
    const unsynced = existing.filter((g) => !g.synced);
    if (unsynced.length >= 20) {
      unsynced.sort((a, b) => a.at - b.at);
      await db.delete(STORES.GEOFENCE, unsynced[0].id);
    }
    await db.put(STORES.GEOFENCE, ping);
  }
}

/**
 * Get the latest unsynced geofence ping for an attempt.
 */
export async function getLatestUnsyncedGeofence(attemptId: string): Promise<StoredGeofence | null> {
  const db = await getDb();
  if (!db) return null;

  const all = await db.getAllFromIndex(STORES.GEOFENCE, "attemptId", attemptId);
  const unsynced = all.filter((g) => !g.synced).sort((a, b) => b.at - a.at);
  return unsynced[0] || null;
}

/**
 * Mark geofence pings as synced.
 */
export async function markGeofenceSynced(ids: string[]): Promise<void> {
  const db = await getDb();
  if (db) {
    for (const id of ids) {
      const ping = await db.get(STORES.GEOFENCE, id);
      if (ping) {
        ping.synced = true;
        await db.put(STORES.GEOFENCE, ping);
      }
    }
  }
}

// ==================== METADATA ====================

/** Answers, snapshots and events of this attempt that have not been uploaded yet, counted from what is stored right now. */
async function countUnsynced(db: IDBPDatabase, attemptId: string): Promise<number> {
  const unsyncedAnswers = (await db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId)).filter((a) => !a.synced && !a.rejected).length;
  const unsyncedSnapshots = (await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId)).filter((s) => !s.synced).length;
  const unsyncedEvents = (await db.getAllFromIndex(STORES.EVENTS, "attemptId", attemptId)).filter((e) => !e.synced).length;
  return unsyncedAnswers + unsyncedSnapshots + unsyncedEvents;
}

/**
 * Update attempt metadata (last activity, unsynced count).
 */
async function updateAttemptMeta(attemptId: string, examTitle?: string): Promise<void> {
  const db = await getDb();
  if (!db) return;

  const existing = await db.get(STORES.META, attemptId) as AttemptMeta | undefined;

  const meta: AttemptMeta = {
    attemptId,
    examTitle: examTitle || existing?.examTitle || "Exam",
    startedAt: existing?.startedAt || Date.now(),
    lastActivity: Date.now(),
    unsyncedCount: await countUnsynced(db, attemptId),
  };

  await db.put(STORES.META, meta);
}

/**
 * Get metadata for an attempt.
 */
export async function getAttemptMeta(attemptId: string): Promise<AttemptMeta | null> {
  const db = await getDb();
  if (!db) return null;
  return db.get(STORES.META, attemptId);
}

/**
 * Set the exam title in metadata.
 */
export async function setAttemptExamTitle(attemptId: string, examTitle: string): Promise<void> {
  await updateAttemptMeta(attemptId, examTitle);
}

// ==================== SAVED EXAM + DELIVERY ====================

/** The exam as the server served it, kept on the computer so the exam page can reopen with no internet. */
export interface StoredPackage {
  attemptId: string;
  /** When it was saved, by this computer's clock (ms) — with the server's time in `data`, it re-anchors the countdown. */
  savedAt: number;
  /** The server's load response for the attempt. */
  data: unknown;
}

/** What it takes to hand the answers in later, with no sign-in: a token that works for this one attempt only, and whether the
 *  student has pressed Finish (so the delivery should also finish the attempt). */
export interface StoredDelivery {
  attemptId: string;
  token: string;
  savedAt: number;
  finishedAt?: number;
}

const pkgKey = (attemptId: string) => `orcalis_pkg_${attemptId}`;
const deliveryKey = (attemptId: string) => `orcalis_delivery_${attemptId}`;

function lsGet<T>(key: string): T | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}
function lsSet(key: string, value: unknown): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

export async function savePackage(pkg: StoredPackage): Promise<void> {
  const db = await getDb();
  if (db) { await db.put(STORES.PACKAGES, pkg); return; }
  lsSet(pkgKey(pkg.attemptId), pkg);
}

export async function loadPackage(attemptId: string): Promise<StoredPackage | null> {
  const db = await getDb();
  if (db) return ((await db.get(STORES.PACKAGES, attemptId)) as StoredPackage | undefined) ?? null;
  return lsGet<StoredPackage>(pkgKey(attemptId));
}

export async function getDelivery(attemptId: string): Promise<StoredDelivery | null> {
  const db = await getDb();
  if (db) return ((await db.get(STORES.DELIVERY, attemptId)) as StoredDelivery | undefined) ?? null;
  return lsGet<StoredDelivery>(deliveryKey(attemptId));
}

async function putDelivery(rec: StoredDelivery): Promise<void> {
  const db = await getDb();
  if (db) await db.put(STORES.DELIVERY, rec);
  else lsSet(deliveryKey(rec.attemptId), rec);
}

/** Keeps the delivery token for an attempt (the server gives a fresh one each time the exam loads). Never forgets a Finish. */
export async function saveDeliveryToken(attemptId: string, token: string): Promise<void> {
  if (!token) return;
  const existing = await getDelivery(attemptId);
  await putDelivery({ attemptId, token, savedAt: Date.now(), finishedAt: existing?.finishedAt });
}

/** Remembers that the student pressed Finish (or time ran out) while the answers could not all be sent. */
export async function markFinished(attemptId: string, at: number = Date.now()): Promise<void> {
  const existing = await getDelivery(attemptId);
  await putDelivery({ attemptId, token: existing?.token ?? "", savedAt: existing?.savedAt ?? Date.now(), finishedAt: existing?.finishedAt ?? at });
}

/** The attempts on this computer that still have something to hand in: answers not yet received, or a Finish not yet confirmed. */
export async function listAttemptsAwaitingDelivery(): Promise<string[]> {
  const ids = new Set<string>();
  const db = await getDb();
  if (db) {
    for (const a of (await db.getAll(STORES.ANSWERS)) as StoredAnswer[]) if (!a.synced && !a.rejected) ids.add(a.attemptId);
    for (const d of (await db.getAll(STORES.DELIVERY)) as StoredDelivery[]) if (d.finishedAt) ids.add(d.attemptId);
  } else if (typeof localStorage !== "undefined") {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key.startsWith("orcalis_answer_")) {
        const a = lsGet<StoredAnswer>(key);
        if (a && !a.synced && !a.rejected && a.attemptId) ids.add(a.attemptId);
      } else if (key.startsWith("orcalis_delivery_")) {
        const d = lsGet<StoredDelivery>(key);
        if (d?.finishedAt) ids.add(d.attemptId);
      }
    }
  }
  return [...ids];
}

/** Removes the cached pictures/audio/video of an attempt's questions. */
export async function deleteExamMedia(attemptId: string): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(EXAM_MEDIA_CACHE);
    for (const req of await cache.keys()) if (req.url.includes(`/api/attempts/${attemptId}/media/`)) await cache.delete(req);
  } catch { /* nothing cached, or the Cache API is not available */ }
}

// ==================== CLEANUP ====================

/**
 * Clean up all synced data for an attempt (call after successful submit).
 */
export async function cleanupAttempt(attemptId: string): Promise<void> {
  const db = await getDb();
  if (db) {
    await db.delete(STORES.PACKAGES, attemptId);
    await db.delete(STORES.DELIVERY, attemptId);

    // Delete all data for this attempt
    const answers = await db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId);
    for (const a of answers) await db.delete(STORES.ANSWERS, a.id);

    const snapshots = await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId);
    for (const s of snapshots) await db.delete(STORES.SNAPSHOTS, s.id);

    const events = await db.getAllFromIndex(STORES.EVENTS, "attemptId", attemptId);
    for (const e of events) await db.delete(STORES.EVENTS, e.id);

    const geofence = await db.getAllFromIndex(STORES.GEOFENCE, "attemptId", attemptId);
    for (const g of geofence) await db.delete(STORES.GEOFENCE, g.id);

    await db.delete(STORES.META, attemptId);
  }

  // Also clean localStorage
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.includes(attemptId)) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach((k) => localStorage.removeItem(k));

  await deleteExamMedia(attemptId);
}

/**
 * Get total unsynced count for an attempt.
 */
export async function getUnsyncedCount(attemptId: string): Promise<number> {
  // Counted from what is stored now, not read from the saved summary: the summary is only refreshed when something is saved, so
  // after a successful upload it still said "1" and the exam header kept showing "1 pending".
  const db = await getDb();
  if (!db) return (await getUnsyncedAnswers(attemptId)).length;
  return countUnsynced(db, attemptId);
}

/**
 * Check if IndexedDB is available.
 */
export function isIndexedDBAvailable(): boolean {
  return dbAvailable;
}

/**
 * Estimate storage usage for an attempt.
 */
export async function estimateStorageUsage(attemptId: string): Promise<{ bytes: number; items: number }> {
  const db = await getDb();
  if (!db) return { bytes: 0, items: 0 };

  let bytes = 0;
  let items = 0;

  const answers = await db.getAllFromIndex(STORES.ANSWERS, "attemptId", attemptId);
  items += answers.length;
  bytes += answers.reduce((sum, a) => sum + JSON.stringify(a).length, 0);

  const snapshots = await db.getAllFromIndex(STORES.SNAPSHOTS, "attemptId", attemptId);
  items += snapshots.length;
  bytes += snapshots.reduce((sum, s) => sum + (s.image?.length || 0), 0);

  const events = await db.getAllFromIndex(STORES.EVENTS, "attemptId", attemptId);
  items += events.length;
  bytes += events.reduce((sum, e) => sum + JSON.stringify(e).length, 0);

  return { bytes, items };
}
