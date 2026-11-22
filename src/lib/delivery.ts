// Hands in the answers saved on this computer. Used by the receipt page, by the strip on the student's pages, and (in plain
// JavaScript, same rules) by the background sender in public/sw.js.
//
// The answers go to POST /api/deliver together with the attempt's delivery token, so no sign-in is needed: it works after a
// restart, after signing out, even for an exam the student can no longer open. The server applies the normal rules (an answer
// written before the deadline is accepted for a few days after the exam closes, and is marked "recovered"). Nothing is deleted
// from this computer until the server has confirmed it.
import {
  getDelivery, getUnsyncedAnswers, getRejectedAnswers, markAnswerSynced, markAnswerRejected, listAttemptsAwaitingDelivery, cleanupAttempt,
  type StoredAnswer, type StoredDelivery,
} from "./offlineStorage";
import { api, ApiError, isNetworkFailure } from "./api";

export interface DeliveredResult { questionId?: unknown; ok: boolean; status?: number; stale?: boolean; late?: boolean; error?: string }
export interface DeliverResponse { results: DeliveredResult[]; attemptStatus: string; finished: boolean; finishError?: string }

export interface DeliveryDeps {
  post: (path: string, body: unknown) => Promise<unknown>;
  listAttempts: () => Promise<string[]>;
  getUnsynced: (attemptId: string) => Promise<StoredAnswer[]>;
  getRejected: (attemptId: string) => Promise<StoredAnswer[]>;
  markSynced: (answer: StoredAnswer) => Promise<void>;
  markRejected: (answer: StoredAnswer) => Promise<void>;
  getDelivery: (attemptId: string) => Promise<StoredDelivery | null>;
  clearAttempt: (attemptId: string) => Promise<void>;
  isNetworkFailure: (e: unknown) => boolean;
}

export interface AttemptDelivery {
  attemptId: string;
  /** Answers the server accepted in this run. */
  sent: number;
  /** Answers the server refused for good (see StoredAnswer.rejected) — total on this computer. */
  rejected: number;
  /** Answers still on this computer waiting to be sent. */
  waiting: number;
  /** The student's Finish has reached the server (or the exam was already closed). */
  finished: boolean;
  /** Nothing is left to hand in and the data on this computer was cleared. */
  done: boolean;
  /** The server could not be reached; try again later. */
  offline: boolean;
}

const CHUNK = 50;

/** Answers older than this can no longer be accepted (the server takes late answers for 3 days, the token lasts 5): they are
 *  removed from this computer instead of being retried forever. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The server's per-answer verdict: accepted, refused for good (the exam can't take it), or "try again later". */
function verdict(r: DeliveredResult | undefined): "accepted" | "refused" | "retry" {
  if (!r) return "retry";
  if (r.ok) return "accepted";
  return r.status === 400 || r.status === 409 ? "refused" : "retry";
}

export async function deliverAttempt(attemptId: string, deps: DeliveryDeps): Promise<AttemptDelivery> {
  const out: AttemptDelivery = { attemptId, sent: 0, rejected: 0, waiting: 0, finished: false, done: false, offline: false };
  const delivery = await deps.getDelivery(attemptId);
  const token = delivery?.token || "";
  let answers = await deps.getUnsynced(attemptId);

  // Left over from long ago and still not accepted: clean up rather than try for ever.
  const newest = Math.max(delivery?.savedAt ?? 0, delivery?.finishedAt ?? 0, ...answers.map((a) => a.savedAt));
  if (newest > 0 && Date.now() - newest > KEEP_MS) {
    await deps.clearAttempt(attemptId);
    out.done = true;
    return out;
  }

  const send = async (batch: StoredAnswer[], finish: boolean): Promise<DeliverResponse | null> => {
    try {
      if (token) {
        return await deps.post("/deliver", { token, finish, answers: batch.map((a) => ({ questionId: a.questionId, value: a.value, savedAt: a.savedAt })) }) as DeliverResponse;
      }
      // No token on this computer (an older exam): use the normal routes — works while someone is signed in as this student.
      const results: DeliveredResult[] = [];
      for (const a of batch) {
        try {
          await deps.post(`/attempts/${attemptId}/answer`, { questionId: a.questionId, value: a.value, clientSavedAt: a.savedAt });
          results.push({ ok: true });
        } catch (e) {
          if (deps.isNetworkFailure(e)) throw e;
          results.push({ ok: false, status: e instanceof ApiError ? e.status : 0 });
        }
      }
      let finished = false;
      if (finish) { await deps.post(`/attempts/${attemptId}/submit`, {}); finished = true; }
      return { results, attemptStatus: finished ? "submitted" : "in_progress", finished };
    } catch (e) {
      if (deps.isNetworkFailure(e)) { out.offline = true; return null; }
      if (e instanceof ApiError && e.status === 401 && token) return null; // token expired / not valid: leave it for the sign-in route
      return null;
    }
  };

  // 1. the saved answers, a chunk at a time
  for (let i = 0; i < answers.length && !out.offline; i += CHUNK) {
    const batch = answers.slice(i, i + CHUNK);
    const resp = await send(batch, false);
    if (!resp) break;
    for (let j = 0; j < batch.length; j++) {
      const v = verdict(resp.results[j]);
      if (v === "accepted") { await deps.markSynced(batch[j]); out.sent++; }
      else if (v === "refused") await deps.markRejected(batch[j]);
    }
  }

  answers = await deps.getUnsynced(attemptId);
  out.waiting = answers.length;
  out.rejected = (await deps.getRejected(attemptId)).length;

  // 2. the student's Finish (only once every answer is in)
  const wantsFinish = !!delivery?.finishedAt;
  let attemptClosed = false;
  if (!out.offline && out.waiting === 0) {
    if (wantsFinish) {
      const resp = await send([], true);
      if (resp?.finished) { out.finished = true; attemptClosed = true; }
    } else {
      const resp = await send([], false); // nothing to add: asks the server where the attempt stands
      attemptClosed = resp?.attemptStatus === "submitted";
      out.finished = attemptClosed;
    }
  }

  // 3. everything handed in and the exam is closed: free the space on this computer (unless an answer was refused — the student
  //    is told about those first).
  if (!out.offline && out.waiting === 0 && attemptClosed && out.rejected === 0) {
    await deps.clearAttempt(attemptId);
    out.done = true;
  }
  return out;
}

let running: Promise<AttemptDelivery[]> | null = null;

/** Hands in everything waiting on this computer. Never runs twice at once. */
export function deliverAll(deps: DeliveryDeps): Promise<AttemptDelivery[]> {
  if (running) return running;
  running = (async () => {
    const results: AttemptDelivery[] = [];
    for (const id of await deps.listAttempts()) {
      const r = await deliverAttempt(id, deps);
      results.push(r);
      if (r.offline) break; // no point trying the others
    }
    return results;
  })().finally(() => { running = null; });
  return running;
}

/** The real thing, wired to this app's storage and API. */
export const liveDeps: DeliveryDeps = {
  post: (path, body) => api.post(path, body),
  listAttempts: listAttemptsAwaitingDelivery,
  getUnsynced: getUnsyncedAnswers,
  getRejected: getRejectedAnswers,
  markSynced: markAnswerSynced,
  markRejected: markAnswerRejected,
  getDelivery,
  clearAttempt: cleanupAttempt,
  isNetworkFailure,
};
