import { describe, it, expect } from "vitest";
import jwt from "jsonwebtoken";
import { deliveryToken, verifyDeliveryToken } from "../server/auth.ts";
import { isPurposeToken } from "../server/tokenKind.ts";
import { env } from "../server/env.ts";

describe("the delivery token (hands in the answers of one exam, nothing else)", () => {
  it("names the student and the attempt it was made for", () => {
    expect(verifyDeliveryToken(deliveryToken("att-1", "user-1"))).toEqual({ userId: "user-1", attemptId: "att-1" });
  });

  it("is refused if it was tampered with, signed with another secret, or has expired", () => {
    const good = deliveryToken("att-1", "user-1");
    expect(verifyDeliveryToken(good.slice(0, -3) + "abc")).toBeNull();
    expect(verifyDeliveryToken(jwt.sign({ sub: "user-1", att: "att-1", deliver: true }, "another-secret"))).toBeNull();
    expect(verifyDeliveryToken(jwt.sign({ sub: "user-1", att: "att-1", deliver: true }, env.jwtSecret, { expiresIn: -10 }))).toBeNull();
  });

  it("is not accepted from a session cookie, a setup link or a 2FA step, and the reverse", () => {
    const session = jwt.sign({ sub: "user-1", tv: 0, tenantId: "T1", sid: "s1" }, env.jwtSecret);
    const twofa = jwt.sign({ sub: "user-1", p2fa: true }, env.jwtSecret);
    expect(verifyDeliveryToken(session)).toBeNull();
    expect(verifyDeliveryToken(twofa)).toBeNull();
    // and the delivery token must never pass as a sign-in
    expect(isPurposeToken(jwt.verify(deliveryToken("att-1", "user-1"), env.jwtSecret))).toBe(true);
  });

  it("is refused when it is missing, empty, not text, or absurdly long", () => {
    for (const bad of [undefined, null, "", 42, {}, "x".repeat(3000)]) expect(verifyDeliveryToken(bad)).toBeNull();
  });

  it("lasts longer than the window in which late answers are accepted", async () => {
    const { LATE_SYNC_GRACE_MS } = await import("../server/grading.ts");
    const p = jwt.decode(deliveryToken("a", "u")) as { iat: number; exp: number };
    const lifetimeMs = (p.exp - p.iat) * 1000;
    expect(lifetimeMs).toBeGreaterThan(LATE_SYNC_GRACE_MS + 4 * 3600_000); // the window + a long exam
  });
});
