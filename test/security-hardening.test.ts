import { describe, it, expect } from "vitest";
import jwt from "jsonwebtoken";
import fs from "node:fs";
import { apiRateKey, isPrivateIp, safeLookup, postWebhook, SCRIPT_CDN_HOSTS } from "../server/security.ts";
import { env } from "../server/env.ts";
import { examForStudent } from "../server/examPublic.ts";
import type { Exam } from "../shared/types.ts";
import { DEFAULT_LOCKDOWN } from "../shared/types.ts";

describe("rate-limit key (server/security.ts)", () => {
  it("counts a real session by that session, not by what the cookie text happens to be", () => {
    const token = jwt.sign({ sub: "u1", sid: "sess1" }, env.jwtSecret);
    expect(apiRateKey({ orcalis_session: token }, "1.2.3.4")).toBe("sess:sess1");
    // a different token for the same session (e.g. a refresh) is still the same budget
    const token2 = jwt.sign({ sub: "u1", sid: "sess1", iat: 1 }, env.jwtSecret);
    expect(apiRateKey({ orcalis_session: token2 }, "9.9.9.9")).toBe("sess:sess1");
  });

  it("counts a made-up or wrongly signed cookie by IP, so changing the cookie text gets no new budget", () => {
    expect(apiRateKey({ orcalis_session: "abc" }, "1.2.3.4")).toBe("ip:1.2.3.4");
    expect(apiRateKey({ orcalis_session: "xyz" }, "1.2.3.4")).toBe("ip:1.2.3.4");
    const forged = jwt.sign({ sub: "u1", sid: "s" }, "some-other-secret");
    expect(apiRateKey({ orcalis_session: forged }, "1.2.3.4")).toBe("ip:1.2.3.4");
  });

  it("counts the Super Admin session separately, and no cookie as the IP", () => {
    const token = jwt.sign({ sub: "sa1", sid: "sx" }, env.superAdminJwtSecret);
    expect(apiRateKey({ orcalis_superadmin_session: token }, "1.2.3.4")).toBe("sa:sx");
    expect(apiRateKey(undefined, "1.2.3.4")).toBe("ip:1.2.3.4");
    expect(apiRateKey({}, undefined)).toBe("ip:unknown");
  });
});

describe("webhook safety (server/security.ts)", () => {
  it("recognises private, loopback, link-local and cloud-metadata addresses", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.4.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd12::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "93.184.216.34", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it("refuses to connect to a name that resolves to an internal address, at the moment of connecting", async () => {
    const result = await new Promise<{ err: NodeJS.ErrnoException | null }>((resolve) => {
      safeLookup("localhost", {}, (err) => resolve({ err }));
    });
    expect(result.err).not.toBeNull();
  });

  it("lets a public address through, in the one-address and the all-addresses form", async () => {
    const one = await new Promise<{ err: unknown; address: unknown }>((resolve) => safeLookup("93.184.216.34", {}, (err, address) => resolve({ err, address })));
    expect(one.err).toBeNull();
    expect(one.address).toBe("93.184.216.34");
    const all = await new Promise<{ err: unknown; address: unknown }>((resolve) => safeLookup("93.184.216.34", { all: true }, (err, address) => resolve({ err, address })));
    expect(all.err).toBeNull();
    expect(Array.isArray(all.address)).toBe(true);
  });

  it("only sends to https addresses", async () => {
    await expect(postWebhook("http://example.com/hook", {}, "{}")).rejects.toThrow(/https/i);
    await expect(postWebhook("not a url", {}, "{}")).rejects.toBeTruthy();
    // an internal address is refused before anything is sent
    await expect(postWebhook("https://localhost:9/hook", {}, "{}", 2000)).rejects.toBeTruthy();
  });
});

describe("script sources in the browser security policy", () => {
  it("allow this site and named CDN hosts only, not every https site", () => {
    expect(SCRIPT_CDN_HOSTS.length).toBeGreaterThan(0);
    for (const host of SCRIPT_CDN_HOSTS) expect(host).toMatch(/^https:\/\/[a-z0-9.-]+$/);
    const htaccess = fs.readFileSync(new URL("../public/.htaccess", import.meta.url), "utf8");
    const scriptSrc = /script-src([^;]*);/.exec(htaccess)?.[1] ?? "";
    expect(scriptSrc).not.toMatch(/\shttps:(\s|$)/); // no bare "https:"
    for (const host of SCRIPT_CDN_HOSTS) expect(scriptSrc).toContain(host); // the two copies of the policy agree
  });
});

describe("what a student is sent about an exam (server/examPublic.ts)", () => {
  const exam = {
    id: "e1", title: "Maths", code: "M1", description: "", durationMinutes: 30, passingScore: 50, proctored: true, status: "published",
    enrollment: "open", createdAt: "2026-01-01T00:00:00Z",
    lockdown: { ...DEFAULT_LOCKDOWN, requireSafeExamBrowser: true, sebLaunchUrl: "sebs://x", sebConfigKeys: ["secret-config-key"], sebBrowserExamKeys: ["secret-bek"] },
  } as Exam;

  it("removes the Safe Exam Browser keys but keeps everything the exam pages need", () => {
    const out = examForStudent(exam);
    expect(out.lockdown.sebConfigKeys).toEqual([]);
    expect(out.lockdown.sebBrowserExamKeys).toEqual([]);
    expect(out.lockdown.requireSafeExamBrowser).toBe(true);
    expect(out.lockdown.sebLaunchUrl).toBe("sebs://x");
    expect(out.title).toBe("Maths");
    expect(JSON.stringify(out)).not.toContain("secret-config-key");
    expect(JSON.stringify(out)).not.toContain("secret-bek");
  });

  it("does not change the stored exam", () => {
    examForStudent(exam);
    expect(exam.lockdown.sebConfigKeys).toEqual(["secret-config-key"]);
  });
});
