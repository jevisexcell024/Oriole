import { describe, it, expect } from "vitest";
import jwt from "jsonwebtoken";
import { isPurposeToken } from "../server/tokenKind.ts";

const SECRET = "test-secret";
const read = (payload: object) => jwt.verify(jwt.sign(payload, SECRET), SECRET);

describe("telling session tokens apart from single-purpose tokens", () => {
  it("rejects the 2FA step token, the password setup token and the password reset token", () => {
    expect(isPurposeToken(read({ sub: "u1", p2fa: true }))).toBe(true);
    expect(isPurposeToken(read({ sub: "u1", pwSetup: true }))).toBe(true);
    expect(isPurposeToken(read({ sub: "u1", pwReset: true, pf: "abc" }))).toBe(true);
  });

  it("accepts a normal session token, for a student, staff member or Super Admin", () => {
    expect(isPurposeToken(read({ sub: "u1", role: "candidate", tv: 0, tenantId: "T1", sid: "s1" }))).toBe(false);
    expect(isPurposeToken(read({ sub: "sa1", tv: 2, sid: "s9" }))).toBe(false);
    expect(isPurposeToken(read({ sub: "u1", imp: "sa1", sid: "s2" }))).toBe(false);
  });

  it("is not fooled by a purpose claim that is not literally true, and copes with odd input", () => {
    expect(isPurposeToken({ p2fa: false })).toBe(false);
    expect(isPurposeToken({ p2fa: "yes" })).toBe(false);
    expect(isPurposeToken(null)).toBe(false);
    expect(isPurposeToken(undefined)).toBe(false);
    expect(isPurposeToken("a string")).toBe(false);
  });
});
