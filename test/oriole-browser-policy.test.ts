import { describe, it, expect } from "vitest";
import {
  parseConfig, isAllowedNavigation, parseLaunchArg, findLaunchArg, proofFor, blockedShortcut, isExitShortcut, hashExitPassword,
  exitPasswordOk, displayProblem, allowedPermission, type KeyInput,
} from "../oriole-browser/src/policy.ts";
import { checkOrioleBrowser } from "../server/lockedBrowser.ts";
import { ORIOLE_PROOF_HEADER, ORIOLE_VERSION_HEADER } from "../shared/orioleBrowser.ts";

const KEY = "0123456789abcdef-school-key";
const cfg = parseConfig({ startUrl: "https://oriole.school.edu", key: KEY, extraAllowedHosts: ["login.microsoftonline.com"] });
const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({ type: "keyDown", key: k, control: false, alt: false, shift: false, meta: false, ...mods });

describe("reading config.json", () => {
  it("accepts a normal config and tidies it", () => {
    expect(cfg.startUrl).toBe("https://oriole.school.edu/");
    expect(cfg.extraAllowedHosts).toEqual(["login.microsoftonline.com"]);
    expect(cfg.exitPasswordHash).toBeUndefined();
  });

  it("explains what is wrong in words an IT person can act on", () => {
    expect(() => parseConfig({ key: KEY })).toThrow(/startUrl/);
    expect(() => parseConfig({ startUrl: "oriole.school.edu", key: KEY })).toThrow(/startUrl/);
    expect(() => parseConfig({ startUrl: "http://oriole.school.edu", key: KEY })).toThrow(/https/);
    expect(() => parseConfig({ startUrl: "https://oriole.school.edu", key: "short" })).toThrow(/key/);
    expect(() => parseConfig({ startUrl: "https://oriole.school.edu", key: KEY, exitPasswordHash: "plain-password" })).toThrow(/exitPasswordHash/);
  });

  it("allows plain http only for localhost, for testing", () => {
    expect(parseConfig({ startUrl: "http://localhost:5180", key: KEY }).startUrl).toBe("http://localhost:5180/");
    expect(parseConfig({ startUrl: "http://127.0.0.1:8787", key: KEY }).startUrl).toBe("http://127.0.0.1:8787/");
  });
});

describe("which pages the app may show", () => {
  it("the school's own site, on any path", () => {
    expect(isAllowedNavigation("https://oriole.school.edu/exams/1/checkin", cfg)).toBe(true);
    expect(isAllowedNavigation("https://oriole.school.edu", cfg)).toBe(true);
  });

  it("the extra sites in the config (https only), and nothing else", () => {
    expect(isAllowedNavigation("https://login.microsoftonline.com/common/oauth2", cfg)).toBe(true);
    expect(isAllowedNavigation("http://login.microsoftonline.com/", cfg)).toBe(false);
    expect(isAllowedNavigation("https://www.google.com", cfg)).toBe(false);
    expect(isAllowedNavigation("https://oriole.school.edu.evil.example/", cfg)).toBe(false);
    expect(isAllowedNavigation("https://evil.example/https://oriole.school.edu", cfg)).toBe(false);
    expect(isAllowedNavigation("http://oriole.school.edu/", cfg)).toBe(false); // other scheme = other origin
    expect(isAllowedNavigation("file:///C:/Windows/win.ini", cfg)).toBe(false);
    expect(isAllowedNavigation("javascript:alert(1)", cfg)).toBe(false);
    expect(isAllowedNavigation("not a url", cfg)).toBe(false);
  });
});

describe("oriole:// links", () => {
  const link = (u: string) => `oriole://open?url=${encodeURIComponent(u)}`;

  it("open the school's own pages", () => {
    expect(parseLaunchArg(link("https://oriole.school.edu/exams/r1/checkin"), cfg)).toBe("https://oriole.school.edu/exams/r1/checkin");
  });

  it("can never be used to open anyone else's page", () => {
    expect(parseLaunchArg(link("https://evil.example/phish"), cfg)).toBeNull();
    expect(parseLaunchArg(link("https://oriole.school.edu.evil.example/"), cfg)).toBeNull();
    expect(parseLaunchArg(link("file:///C:/x"), cfg)).toBeNull();
    expect(parseLaunchArg("oriole://open", cfg)).toBeNull();
    expect(parseLaunchArg("https://oriole.school.edu/", cfg)).toBeNull(); // not an oriole:// link
    expect(parseLaunchArg("garbage", cfg)).toBeNull();
  });

  it("are found among the arguments Windows starts the app with", () => {
    expect(findLaunchArg(["C:\\app\\Oriole.exe", "--flag", "oriole://open?url=x"])).toBe("oriole://open?url=x");
    expect(findLaunchArg(["C:\\app\\Oriole.exe"])).toBeUndefined();
  });
});

describe("the proof sent to the server", () => {
  it("is exactly what the server's check accepts (the app and the server agree)", () => {
    const path = "/api/attempts/a1/answer";
    const proof = proofFor(`https://oriole.school.edu${path}`, KEY);
    const request = { originalUrl: path, protocol: "https", headers: { host: "oriole.school.edu", "x-forwarded-proto": "https", [ORIOLE_VERSION_HEADER]: "1.0.0", [ORIOLE_PROOF_HEADER]: proof } } as never;
    expect(checkOrioleBrowser(request, KEY).ok).toBe(true);
    expect(checkOrioleBrowser(request, "a-different-key-entirely").ok).toBe(false);
  });

  it("is different for every address and every key", () => {
    expect(proofFor("https://a.example/1", KEY)).not.toBe(proofFor("https://a.example/2", KEY));
    expect(proofFor("https://a.example/1", KEY)).not.toBe(proofFor("https://a.example/1", KEY + "x"));
    expect(proofFor("https://a.example/1", KEY)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("keys the app stops", () => {
  it("developer tools, the full-screen toggle, history and the browser's own commands", () => {
    for (const k of [key("F12"), key("F11"), key("I", { control: true, shift: true }), key("j", { control: true, shift: true }), key("u", { control: true }), key("p", { control: true }),
      key("s", { control: true }), key("n", { control: true }), key("t", { control: true }), key("w", { control: true }), key("Tab", { control: true }),
      key("ArrowLeft", { alt: true }), key("N", { control: true, shift: true }), key("u", { meta: true })]) {
      expect(blockedShortcut(k), `${k.key}`).not.toBeNull();
    }
  });

  it("not the ordinary keys, reload, or typing", () => {
    for (const k of [key("a"), key("Enter"), key("F5"), key("r", { control: true }), key("c", { control: true }), key("ArrowLeft"), key("Tab"), key("1", { control: true })]) {
      expect(blockedShortcut(k), `${k.key}`).toBeNull();
    }
  });

  it("only on the press, not the release", () => {
    expect(blockedShortcut({ ...key("F12"), type: "keyUp" })).toBeNull();
  });

  it("the staff exit shortcut is Ctrl+Alt+Shift+Q and nothing similar", () => {
    expect(isExitShortcut(key("Q", { control: true, alt: true, shift: true }))).toBe(true);
    expect(isExitShortcut(key("q", { control: true, alt: true }))).toBe(false);
    expect(isExitShortcut(key("q"))).toBe(false);
  });
});

describe("the staff exit password", () => {
  const hash = hashExitPassword("let-me-out-2026");

  it("accepts the right password and refuses anything else", () => {
    expect(exitPasswordOk("let-me-out-2026", hash)).toBe(true);
    expect(exitPasswordOk("let-me-out-2027", hash)).toBe(false);
    expect(exitPasswordOk("", hash)).toBe(false);
    expect(exitPasswordOk(hash, hash)).toBe(false); // knowing the hash is not knowing the password
  });

  it("with no password configured, nobody can quit that way", () => {
    expect(exitPasswordOk("anything", undefined)).toBe(false);
    expect(exitPasswordOk("", "")).toBe(false);
  });

  it("works with an upper-case hash too", () => {
    expect(exitPasswordOk("let-me-out-2026", hash.toUpperCase())).toBe(true);
  });
});

describe("screens and permissions", () => {
  it("one screen is fine; two or more is a problem with a clear message", () => {
    expect(displayProblem(1)).toBeNull();
    expect(displayProblem(0)).toBeNull();
    expect(displayProblem(2)).toMatch(/second screen/i);
    expect(displayProblem(3)).not.toBeNull();
  });

  it("the school's page may use the camera, microphone, location and full screen; nothing else may ask for more", () => {
    for (const p of ["media", "geolocation", "fullscreen"]) expect(allowedPermission(p, "https://oriole.school.edu/exams", cfg), p).toBe(true);
    for (const p of ["display-capture", "openExternal", "clipboard-read", "notifications", "midiSysex"]) expect(allowedPermission(p, "https://oriole.school.edu/exams", cfg), p).toBe(false);
  });

  it("another site gets nothing, even for the camera", () => {
    expect(allowedPermission("media", "https://evil.example/", cfg)).toBe(false);
  });
});
