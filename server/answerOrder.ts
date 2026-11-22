// An answer can reach the server by two routes at once (the live save and the backup copy kept in the browser), and they can
// arrive in either order. Each carries the moment the student set it on their own device. An answer that was set BEFORE the one
// already stored is out of date and must not overwrite it.
//
// A device clock can be wrong, so the time is only used when it is believable: not in the future (allowing a few seconds of drift).
// A time that isn't believable is ignored, which gives the old behaviour (the last one to arrive wins) rather than dropping answers.

export const CLOCK_SKEW_MS = 5_000;

/** The device's save time if it can be used to order answers, otherwise undefined. */
export function trustedStamp(value: unknown, nowMs: number = Date.now()): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n <= nowMs + CLOCK_SKEW_MS ? n : undefined;
}

/** True when the incoming answer was set on the device before the stored one, so it must be ignored. */
export function isStaleAnswer(storedStamp: number | undefined, incoming: unknown, nowMs: number = Date.now()): boolean {
  const inc = trustedStamp(incoming, nowMs);
  return storedStamp !== undefined && inc !== undefined && inc < storedStamp;
}
