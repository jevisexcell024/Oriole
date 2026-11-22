import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { answerStamp, seedAnswerStamp } from "@/lib/answerStamp";

export type SaveState = "saved" | "saving" | "error" | "offline";

/**
 * Resilient answer saving for an exam attempt.
 *  - Optimistic: the caller updates its own UI immediately.
 *  - Durable: every pending write is mirrored to localStorage, so a crash,
 *    reload, or internet drop doesn't lose answers — they re-flush on reconnect.
 *  - Self-healing: failed saves stay queued and retry with backoff; the browser
 *    "online" event triggers an immediate flush so recovery is instant.
 *  - Offline-aware: distinguishes a full internet drop ("offline") from a
 *    transient server error ("error / reconnecting").
 *  - flushNow() lets submit block until everything is persisted.
 *  - Each queued answer keeps the moment it was actually set on this device
 *    (`at`), sent along with the save. If a full outage keeps the queue from
 *    flushing until after this exam has already been auto-submitted for
 *    running out of time, the server accepts a short late catch-up — but
 *    only because this timestamp proves the answer was written before the
 *    cutoff, not typed in afterward. See the grace-window check in
 *    POST /api/attempts/:id/answer.
 */
export function useAnswerSync(attemptId: string | undefined) {
  const key = attemptId ? `orcalis_pending_${attemptId}` : "";
  const pending = useRef<Map<string, { value: string; at: number }>>(new Map());
  const inFlight = useRef(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failedPasses = useRef(0); // consecutive failed flushes — drives the retry back-off
  const onClosedRef = useRef<(() => void) | null>(null);
  const [state, setState] = useState<SaveState>(
    typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "saved",
  );

  const persist = useCallback(() => {
    if (!key) return;
    try {
      if (pending.current.size === 0) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify([...pending.current]));
    } catch { /* storage may be unavailable */ }
  }, [key]);

  const flush = useCallback(async () => {
    if (!attemptId || inFlight.current) return;
    if (!navigator.onLine) { setState("offline"); return; }
    if (pending.current.size === 0) { setState("saved"); return; }
    inFlight.current = true;
    setState("saving");
    for (const [qid, entry] of [...pending.current]) {
      try {
        await api.post(`/attempts/${attemptId}/answer`, { questionId: qid, value: entry.value, clientSavedAt: entry.at });
        if (pending.current.get(qid)?.value === entry.value) pending.current.delete(qid);
      } catch (e) {
        if (e instanceof Error && /time is up|closed/i.test(e.message)) {
          pending.current.clear(); persist(); inFlight.current = false;
          onClosedRef.current?.();
          return;
        }
        // transient — leave queued, stop this pass, retry shortly
        break;
      }
    }
    persist();
    inFlight.current = false;
    if (pending.current.size > 0) {
      if (!navigator.onLine) {
        setState("offline");
        // No point scheduling a timer — the 'online' event will flush instead.
      } else {
        setState("error");
        if (retry.current) clearTimeout(retry.current);
        // 3s, 6s, 12s … up to 30s, randomised ±20%: a struggling server gets breathing
        // room instead of every candidate retrying at the same fixed moment.
        const wait = Math.min(30_000, 3_000 * 2 ** failedPasses.current) * (0.8 + Math.random() * 0.4);
        failedPasses.current += 1;
        retry.current = setTimeout(() => { void flush(); }, wait);
      }
    } else {
      failedPasses.current = 0;
      setState("saved");
    }
  }, [attemptId, persist]);

  const setAnswer = useCallback((qid: string, value: string, at: number = answerStamp()) => {
    pending.current.set(qid, { value, at });
    persist();
    if (!navigator.onLine) {
      setState("offline");
      return;
    }
    setState("saving");
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { void flush(); }, 500);
  }, [flush, persist]);

  /** Force a flush with a few retries; resolves true when nothing remains queued. */
  const flushNow = useCallback(async () => {
    for (let i = 0; i < 4 && pending.current.size > 0; i++) {
      await flush();
      if (pending.current.size > 0) await new Promise((r) => setTimeout(r, 600));
    }
    return pending.current.size === 0;
  }, [flush]);

  /** Recover any writes left in localStorage from a previous session. */
  const loadPersisted = useCallback((): Record<string, string> => {
    if (!key) return {};
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return {};
      const entries = JSON.parse(raw) as [string, { value: string; at: number }][];
      entries.forEach(([k, v]) => { pending.current.set(k, v); seedAnswerStamp(v.at); });
      if (pending.current.size) { setState("saving"); setTimeout(() => { void flush(); }, 300); }
      return Object.fromEntries(entries.map(([k, v]) => [k, v.value]));
    } catch { return {}; }
  }, [key, flush]);

  const onClosed = useCallback((fn: () => void) => { onClosedRef.current = fn; }, []);

  // React to browser connectivity events.
  // "online"  → flush immediately so recovery is instant rather than waiting for the next retry tick.
  // "offline" → mark state and cancel the retry timer (no point retrying with no connection).
  useEffect(() => {
    const handleOnline = () => {
      if (pending.current.size > 0) {
        setState("saving");
        void flush();
      } else {
        setState("saved");
      }
    };
    const handleOffline = () => {
      setState("offline");
      if (retry.current) { clearTimeout(retry.current); retry.current = null; }
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [flush]);

  useEffect(() => () => {
    if (debounce.current) clearTimeout(debounce.current);
    if (retry.current) clearTimeout(retry.current);
  }, []);

  return { setAnswer, flushNow, loadPersisted, onClosed, state, hasPending: () => pending.current.size > 0 };
}
