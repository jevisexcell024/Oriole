import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { checkOrioleBrowser, verifyLockedBrowser } from "../server/lockedBrowser.ts";
import {
  ORIOLE_PROOF_HEADER, ORIOLE_VERSION_HEADER, compareVersions, orioleLaunchUrl, orioleProofInput, orioleVersionFromUserAgent,
} from "../shared/orioleBrowser.ts";
import type { Exam } from "../shared/types.ts";

const KEY = "school-secret-key";
const sha = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

/** A request as the server sees it behind the host's proxy. */
function req(path: string, headers: Record<string, string> = {}) {
  return { originalUrl: path, protocol: "https", headers: { host: "oriole.example.edu", "x-forwarded-proto": "https", "x-forwarded-host": "oriole.example.edu", ...headers } } as never;
}
const proofFor = (path: string, key = KEY) => sha(orioleProofInput(`https://oriole.example.edu${path}`, key));
const fromApp = (path: string, over: Record<string, string> = {}) => req(path, { [ORIOLE_VERSION_HEADER]: "1.0.0", [ORIOLE_PROOF_HEADER]: proofFor(path), ...over });
const exam = (ld: Record<string, unknown>) => ({ id: "e", lockdown: ld }) as unknown as Exam;

describe("the server's check that a request came from the Oriole Exam Browser", () => {
  it("accepts a request carrying the right proof for its own address", () => {
    expect(checkOrioleBrowser(fromApp("/api/attempts/a1"), KEY)).toEqual({ ok: true });
    expect(checkOrioleBrowser(fromApp("/api/attempts/a1/answer?x=1"), KEY).ok).toBe(true);
  });

  it("refuses an ordinary browser (no headers), and a request with only half of them", () => {
    expect(checkOrioleBrowser(req("/api/attempts/a1"), KEY).ok).toBe(false);
    expect(checkOrioleBrowser(req("/api/attempts/a1", { [ORIOLE_VERSION_HEADER]: "1.0.0" }), KEY).ok).toBe(false);
    expect(checkOrioleBrowser(req("/api/attempts/a1", { [ORIOLE_PROOF_HEADER]: proofFor("/api/attempts/a1") }), KEY).ok).toBe(false);
  });

  it("refuses a proof made with the wrong key, or copied from a different address (no replay)", () => {
    expect(checkOrioleBrowser(fromApp("/api/attempts/a1", { [ORIOLE_PROOF_HEADER]: proofFor("/api/attempts/a1", "another-key") }), KEY).ok).toBe(false);
    expect(checkOrioleBrowser(fromApp("/api/attempts/a2", { [ORIOLE_PROOF_HEADER]: proofFor("/api/attempts/a1") }), KEY).ok).toBe(false);
    expect(checkOrioleBrowser(fromApp("/api/attempts/a1", { [ORIOLE_PROOF_HEADER]: "not-a-hash" }), KEY).ok).toBe(false);
  });

  it("fails closed when the server has no key set, instead of letting everyone in", () => {
    const r = checkOrioleBrowser(fromApp("/api/attempts/a1"), undefined);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/no Oriole Browser key/);
    expect(checkOrioleBrowser(fromApp("/api/attempts/a1"), "").ok).toBe(false);
  });

  it("can require a minimum app version", () => {
    expect(checkOrioleBrowser(fromApp("/x", { [ORIOLE_VERSION_HEADER]: "1.2.0" }), KEY, "1.2.0").ok).toBe(true);
    expect(checkOrioleBrowser(fromApp("/x", { [ORIOLE_VERSION_HEADER]: "1.10.0" }), KEY, "1.9.5").ok).toBe(true);
    const old = checkOrioleBrowser(fromApp("/x", { [ORIOLE_VERSION_HEADER]: "1.1.9" }), KEY, "1.2.0");
    expect(old.ok).toBe(false);
    expect(old.reason).toMatch(/out of date/);
  });
});

describe("which locked browser an exam needs", () => {
  const prev = process.env.ORIOLE_BROWSER_KEY;
  const withKey = <T,>(fn: () => T): T => { process.env.ORIOLE_BROWSER_KEY = KEY; try { return fn(); } finally { if (prev === undefined) delete process.env.ORIOLE_BROWSER_KEY; else process.env.ORIOLE_BROWSER_KEY = prev; } };

  it("lets any browser in when neither is required", () => {
    expect(verifyLockedBrowser(req("/x"), exam({}))).toEqual({ ok: true });
    expect(verifyLockedBrowser(req("/x"), undefined)).toEqual({ ok: true });
  });

  it("requires the Oriole Browser when the exam asks for it, and says so", () => {
    withKey(() => {
      expect(verifyLockedBrowser(fromApp("/api/attempts/a1"), exam({ requireOrioleBrowser: true })).ok).toBe(true);
      const r = verifyLockedBrowser(req("/api/attempts/a1"), exam({ requireOrioleBrowser: true }));
      expect(r.ok).toBe(false);
      expect(r.reason).toMatch(/Oriole Browser/);
    });
  });

  it("with both required, refuses an ordinary browser and names both options", () => {
    withKey(() => {
      const r = verifyLockedBrowser(req("/x"), exam({ requireOrioleBrowser: true, requireSafeExamBrowser: true, sebConfigKeys: ["abc"] }));
      expect(r.ok).toBe(false);
      expect(r.reason).toMatch(/Oriole Browser or in Safe Exam Browser/);
    });
  });

  it("with both required, the Oriole Browser is enough on its own", () => {
    withKey(() => {
      expect(verifyLockedBrowser(fromApp("/api/attempts/a1"), exam({ requireOrioleBrowser: true, requireSafeExamBrowser: true, sebConfigKeys: ["abc"] })).ok).toBe(true);
    });
  });

  it("still enforces Safe Exam Browser alone exactly as before", () => {
    const r = verifyLockedBrowser(req("/x"), exam({ requireSafeExamBrowser: true, sebConfigKeys: ["abc"] }));
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/Safe Exam Browser/);
  });
});

describe("shared helpers for the website and the app", () => {
  it("compares versions numerically, not as text", () => {
    expect(compareVersions("1.10.0", "1.9.3")).toBeGreaterThan(0);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("0.9.9", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("junk", "0.0.0")).toBe(0);
  });

  it("reads the app's version out of the user-agent text", () => {
    expect(orioleVersionFromUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36 OrioleBrowser/1.4.2")).toBe("1.4.2");
    expect(orioleVersionFromUserAgent("Mozilla/5.0 Chrome/130 Safari/537.36")).toBeNull();
    expect(orioleVersionFromUserAgent(undefined)).toBeNull();
  });

  it("builds the link that opens a page in the app, and the proof input ignores any #fragment", () => {
    expect(orioleLaunchUrl("https://oriole.example.edu/exams/r1/checkin?x=1")).toBe("oriole://open?url=https%3A%2F%2Foriole.example.edu%2Fexams%2Fr1%2Fcheckin%3Fx%3D1");
    expect(orioleProofInput("https://a.example/p?q=1#frag", "k")).toBe("https://a.example/p?q=1k");
  });
});
