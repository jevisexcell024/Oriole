// Shared, app-wide view of "answers still waiting on this computer", kept up to date by the runner in components/DeliveryRunner.tsx
// and shown by the strip on the student's pages and by the receipt page.
import { useSyncExternalStore } from "react";
import { deliverAll, liveDeps, type AttemptDelivery } from "./delivery";
import { listAttemptsAwaitingDelivery, getUnsyncedCount } from "./offlineStorage";

export interface DeliveryState {
  /** Attempts that still have answers (or a Finish) waiting to be received by the school. */
  waiting: { attemptId: string; answers: number }[];
  /** True when the last try could not reach the school's server. */
  offline: boolean;
  /** The result of the most recent run, per attempt. */
  last: AttemptDelivery[];
  lastRunAt: number;
}

let state: DeliveryState = { waiting: [], offline: false, last: [], lastRunAt: 0 };
const listeners = new Set<() => void>();
const publish = (next: DeliveryState) => { state = next; for (const l of listeners) l(); };

export function useDeliveryState(): DeliveryState {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => state,
    () => state,
  );
}

/** Reads what is waiting on this computer (without sending anything). */
export async function refreshWaiting(): Promise<void> {
  try {
    const ids = await listAttemptsAwaitingDelivery();
    const waiting = await Promise.all(ids.map(async (attemptId) => ({ attemptId, answers: await getUnsyncedCount(attemptId) })));
    publish({ ...state, waiting });
  } catch { /* storage unavailable: nothing to show */ }
}

/** Hands in everything waiting (when online) and refreshes the view. Safe to call as often as you like. */
export async function runDelivery(): Promise<AttemptDelivery[]> {
  if (typeof navigator !== "undefined" && !navigator.onLine) { await refreshWaiting(); publish({ ...state, offline: true }); return []; }
  let last: AttemptDelivery[] = [];
  try { last = await deliverAll(liveDeps); } catch { /* try again next time */ }
  await refreshWaiting();
  publish({ ...state, offline: last.some((r) => r.offline), last, lastRunAt: Date.now() });
  return last;
}
