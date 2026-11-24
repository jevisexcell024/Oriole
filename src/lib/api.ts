// Thin fetch wrapper around the API. Cookies carry the session automatically.

import { reportMaintenance } from "./maintenance";

// Default per-request timeout. Without this, a request that hangs during a
// server cold-start never settles, which can wedge polling loops (the dashboard
// retry) that guard against overlapping requests. 25s is comfortably longer
// than a warm response (~0.4s) and a normal cold start, but bounded.
const DEFAULT_TIMEOUT_MS = 25_000;

/** An error the SERVER answered with (it was reached). Plain errors from fetch itself (no connection, timeout) are not ApiErrors. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** True when a failed request means "we could not reach the server (or it is down)", as opposed to "the server said no". In that
 *  case nothing is wrong with the data: keep it on the computer and send it again later. */
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
  return true; // fetch rejected (offline, DNS, timeout, aborted)
}

// Answers to a few "same for every page" questions (the sidebar's licence banner, the announcements bell). Each page builds its own
// copy of the sidebar, so without this every click asked the server the same thing again. Any change we send (POST, PATCH, DELETE:
// signing in or out included) forgets them all, and each one is forgotten after `maxAgeMs` anyway.
const recent = new Map<string, { at: number; value: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();
let writes = 0; // counts changes sent, so an answer that was already on its way when a change went out is not kept

/** The answer `getRecent` already has for this path and is still fresh enough to use, or undefined. */
export function peekRecent<T>(path: string, maxAgeMs = 60_000): T | undefined {
  const hit = recent.get(path);
  return hit && Date.now() - hit.at < maxAgeMs ? (hit.value as T) : undefined;
}

/** Like api.get, but reuses a recent answer (and shares one request between callers asking at the same moment). */
export function getRecent<T>(path: string, maxAgeMs = 60_000): Promise<T> {
  const hit = peekRecent<T>(path, maxAgeMs);
  if (hit !== undefined) return Promise.resolve(hit);
  const running = inFlight.get(path) as Promise<T> | undefined;
  if (running) return running;
  const startedAt = writes;
  const p = request<T>(path)
    .then((value) => { if (writes === startedAt) recent.set(path, { at: Date.now(), value }); return value; })
    .finally(() => { if (inFlight.get(path) === p) inFlight.delete(path); });
  inFlight.set(path, p);
  return p;
}

// "Show what I last saw, then update it": the last answer to a page's main question is kept for the rest of the visit, so going back to
// a page shows it at once while the new answer is fetched behind it (a trip to the server takes about half a second, and used to be
// all of the wait). It is forgotten on any change we send — signing in or out included — so nobody sees another person's data or
// their own data from before a save. Only used by read-only list pages (see getSwr's callers), never by anything live.
const swrStore = new Map<string, unknown>();
const SWR_MAX_PAGES = 40;
const remember = (path: string, value: unknown) => {
  if (swrStore.size >= SWR_MAX_PAGES && !swrStore.has(path)) swrStore.delete(swrStore.keys().next().value as string); // oldest out
  swrStore.set(path, value);
};

/**
 * Like `api.get(path).then(onData)`, except that if this page's data was fetched earlier in the visit, `onData` is called with it
 * straight away and then again with the fresh answer (only if that is different). Resolves with the fresh answer; fails like api.get.
 */
export function getSwr<T>(path: string, onData: (data: T) => void): Promise<T> {
  const cached = swrStore.get(path) as T | undefined;
  if (cached !== undefined) onData(cached);
  const startedAt = writes;
  return request<T>(path).then((fresh) => {
    if (writes === startedAt) remember(path, fresh); // an answer that was on its way when a change went out may already be out of date
    if (cached === undefined || JSON.stringify(cached) !== JSON.stringify(fresh)) onData(fresh);
    return fresh;
  });
}

/** Fetches a page's data ahead of time (the pointer is on its link) so `getSwr` has it when the page opens. Failures are ignored. */
export function warmSwr(path: string): void {
  const startedAt = writes;
  void request(path).then((fresh) => { if (writes === startedAt) remember(path, fresh); }).catch(() => {});
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (options.method && options.method !== "GET") { writes++; recent.clear(); inFlight.clear(); swrStore.clear(); }
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    ...options,
    // Caller-provided signal wins; otherwise abort after the default timeout.
    signal: options.signal ?? (typeof AbortSignal !== "undefined" && AbortSignal.timeout
      ? AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
      : undefined),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // Every tenant/candidate route 503s this exact shape while Super Admin
    // has maintenance mode on (server/index.ts) — surface it globally so the
    // app can swap to a full-screen maintenance page instead of scattering
    // broken requests through every route. Any later successful request
    // (including MaintenancePage's own poll) clears it again below.
    if (res.status === 503 && (data as { maintenance?: boolean } | null)?.maintenance) {
      reportMaintenance((data as { error?: string }).error || "The platform is temporarily down for maintenance.");
    }
    throw new ApiError((data as { error?: string })?.error || `Request failed (${res.status})`, res.status);
  }
  reportMaintenance(null);
  return data as T;
}

// Reliably deliver a tiny payload even if the page is navigating/unloading
// (e.g. a violation that triggers an immediate auto-submit). `keepalive` lets
// the request outlive the page transition; we fall back to sendBeacon, then a
// plain fire-and-forget fetch. Used for proctor events so flags are never lost.
export function sendBeaconJson(path: string, body: unknown): void {
  const url = `/api${path}`;
  const payload = JSON.stringify(body ?? {});
  try {
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      if (navigator.sendBeacon(url, blob)) return;
    }
  } catch { /* fall through to keepalive fetch */ }
  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch { /* nothing more we can do */ }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body: body ? JSON.stringify(body) : undefined }),
  del: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "DELETE", body: body ? JSON.stringify(body) : undefined }),
};
