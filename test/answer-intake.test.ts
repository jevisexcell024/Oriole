import { describe, it, expect } from "vitest";
import { decideIntake } from "../server/answerIntake.ts";
import { OUTAGE_GAP_MS } from "../server/lateRecovery.ts";

const D = 1_800_000_000_000; // the deadline
const base = { closed: false, deadlineMs: D, nowMs: D - 600_000, clientSavedAt: D - 700_000, lastContactMs: D - 5_000, lateEligible: false };

describe("saving an answer while the exam is open", () => {
  it("is a normal save, whatever time the computer claims", () => {
    expect(decideIntake(base)).toBe("save");
    expect(decideIntake({ ...base, clientSavedAt: undefined })).toBe("save");
  });

  it("is a normal save right up to the deadline", () => {
    expect(decideIntake({ ...base, nowMs: D })).toBe("save");
  });
});

describe("an answer arriving after time ran out, before the server has closed the attempt", () => {
  const late = { ...base, nowMs: D + 20_000 };

  it("is taken when it was written before the deadline and the student was cut off before time ran out", () => {
    expect(decideIntake({ ...late, lastContactMs: D - 5 * 60_000 })).toBe("gap");
  });

  it("is refused for a student who was in contact right up to the deadline", () => {
    expect(decideIntake({ ...late, lastContactMs: D - 3_000 })).toBe("timeup");
  });

  it("is refused when it claims to be written after the deadline, or gives no usable time", () => {
    const cutOff = { ...late, lastContactMs: D - 5 * 60_000 };
    expect(decideIntake({ ...cutOff, clientSavedAt: D + 1 })).toBe("timeup");
    for (const bad of [undefined, null, "", 0, "x"]) expect(decideIntake({ ...cutOff, clientSavedAt: bad }), String(bad)).toBe("timeup");
  });
});

describe("an answer arriving after the attempt has been closed", () => {
  const closed = { ...base, closed: true, nowMs: D + 3_600_000, lateEligible: true };

  it("is recovered when the student really was cut off before the deadline", () => {
    expect(decideIntake({ ...closed, lastContactMs: D - 10 * 60_000 })).toBe("late");
    expect(decideIntake({ ...closed, lastContactMs: D - OUTAGE_GAP_MS })).toBe("late");
  });

  it("is recovered when the server doesn't know when it last heard from them (for example it was restarted)", () => {
    expect(decideIntake({ ...closed, lastContactMs: undefined })).toBe("late");
  });

  it("is refused for a student who was online to the end: they have nothing to recover, only answers to change", () => {
    expect(decideIntake({ ...closed, lastContactMs: D - 2_000 })).toBe("closed");
    expect(decideIntake({ ...closed, lastContactMs: D })).toBe("closed");
  });

  it("is refused when the exam no longer takes late answers (ended for misconduct, window over, or written too late)", () => {
    expect(decideIntake({ ...closed, lastContactMs: D - 10 * 60_000, lateEligible: false })).toBe("closed");
  });
});
