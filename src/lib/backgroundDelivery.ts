// Two small helpers that make saved answers survive and travel:
//  - requestPersistentStorage(): asks the browser NOT to throw Oriole's saved data away when the disk is nearly full (Windows
//    browsers can clear a site's storage under pressure), which would lose answers that have not been sent yet.
//  - requestBackgroundDelivery(): asks the browser to wake Oriole's background worker (public/sw.js) as soon as the internet is
//    back, even if Oriole is no longer open, so the saved answers are handed in without anyone opening the page.
//    Supported by Chrome and Edge (what the lab computers run); other browsers simply do nothing and the page does it next time.

export const DELIVERY_SYNC_TAG = "orcalis-deliver";

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch { return false; }
}

let lastRequestedAt = 0;

/** Safe to call after every saved answer: it asks at most once every few seconds, and never throws. */
export async function requestBackgroundDelivery(minGapMs = 5000): Promise<boolean> {
  const now = Date.now();
  if (now - lastRequestedAt < minGapMs) return false;
  lastRequestedAt = now;
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
    // `ready` never settles when no background worker is installed (local development), so don't wait for it for long.
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    if (!reg) return false;
    const sync = (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync;
    if (!sync) return false;
    await sync.register(DELIVERY_SYNC_TAG);
    return true;
  } catch { return false; }
}
