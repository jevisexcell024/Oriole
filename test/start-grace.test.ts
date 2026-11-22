import { describe, it, expect } from "vitest";
import { inStartGrace, isStartGraceType, START_GRACE_MS, START_HOLD_MAX_MS } from "../shared/startGrace.ts";

describe("the settling window when an exam opens", () => {
  it("covers the first moments and then ends", () => {
    expect(inStartGrace(0)).toBe(true);
    expect(inStartGrace(START_GRACE_MS - 1)).toBe(true);
    expect(inStartGrace(START_GRACE_MS)).toBe(false);
    expect(inStartGrace(5 * 60_000)).toBe(false);
  });

  it("stays open a little longer while the camera prompt is still showing, but not forever", () => {
    expect(inStartGrace(START_GRACE_MS + 1000, true)).toBe(true);
    expect(inStartGrace(START_HOLD_MAX_MS - 1, true)).toBe(true);
    expect(inStartGrace(START_HOLD_MAX_MS, true)).toBe(false);
    expect(inStartGrace(START_GRACE_MS + 1000, false)).toBe(false);
  });

  it("is lenient, not harsh, when the time can't be worked out", () => {
    expect(inStartGrace(NaN)).toBe(true);
    expect(inStartGrace(-5000)).toBe(true);
  });

  it("covers only the checks the computer can trigger by itself, never deliberate actions", () => {
    for (const t of ["tab_blur", "fullscreen_exit", "multi_monitor", "face_missing", "audio_noise"]) expect(isStartGraceType(t)).toBe(true);
    for (const t of ["copy_attempt", "paste_attempt", "screenshot_attempt", "shortcut_blocked", "incognito", "geofence_exit", "multiple_faces", "nonsense"]) expect(isStartGraceType(t)).toBe(false);
    expect(isStartGraceType(undefined)).toBe(false);
    expect(isStartGraceType(42)).toBe(false);
  });
});
