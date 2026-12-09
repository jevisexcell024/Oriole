import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  parseConfig, isAllowedNavigation, parseLaunchArg, findLaunchArg, proofFor, blockedShortcut, isExitShortcut, hashExitPassword,
  exitPasswordOk, displayProblem, allowedPermission, swallowSystemKey, keyGuardArgs, VK, type KeyInput, type SystemKey,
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

describe("keys Windows handles before any app sees them (Alt+Tab, the Windows key)", () => {
  const sys = (vkCode: number, mods: Partial<SystemKey> = {}): SystemKey => ({ vkCode, alt: false, ctrl: false, shift: false, ...mods });

  it("swallows Alt+Tab, the Windows key (so Win+Tab too), Alt+Esc, Alt+F4 and Ctrl+Esc", () => {
    expect(swallowSystemKey(sys(VK.TAB, { alt: true }))).toMatch(/Alt\+Tab/);
    expect(swallowSystemKey(sys(VK.LWIN))).toMatch(/Windows key/);
    expect(swallowSystemKey(sys(VK.RWIN))).toMatch(/Windows key/);
    expect(swallowSystemKey(sys(VK.ESCAPE, { alt: true }))).not.toBeNull();
    expect(swallowSystemKey(sys(VK.F4, { alt: true }))).not.toBeNull();
    expect(swallowSystemKey(sys(VK.ESCAPE, { ctrl: true }))).not.toBeNull();
  });

  it("holding Alt+Shift does not get Tab past it", () => {
    expect(swallowSystemKey(sys(VK.TAB, { alt: true, shift: true }))).not.toBeNull(); // Alt+Shift+Tab goes backwards through programs
  });

  it("leaves everything else alone: typing, Tab on its own, Ctrl+Tab, and Task Manager (the way out if anything goes wrong)", () => {
    expect(swallowSystemKey(sys(VK.TAB))).toBeNull();
    expect(swallowSystemKey(sys(VK.TAB, { ctrl: true }))).toBeNull();
    expect(swallowSystemKey(sys(VK.ESCAPE))).toBeNull();
    expect(swallowSystemKey(sys(VK.ESCAPE, { ctrl: true, shift: true }))).toBeNull(); // Ctrl+Shift+Esc = Task Manager
    expect(swallowSystemKey(sys(VK.F4))).toBeNull();
    expect(swallowSystemKey(sys(0x41))).toBeNull(); // the letter A
  });

  it("the key guard helper's own rules match the ones tested here, and it never records or sends keys", () => {
    const script = fs.readFileSync(new URL("../oriole-browser/assets/keyguard.ps1", import.meta.url), "utf8");
    for (const [name, code] of Object.entries({ TAB: "0x09", ESCAPE: "0x1B", F4: "0x73", LWIN: "0x5B", RWIN: "0x5C" })) {
      expect(script).toContain(`VK_${name} = ${code}`);
      expect(VK[name as keyof typeof VK]).toBe(parseInt(code, 16));
    }
    expect(script).toContain("if (vk == VK_LWIN || vk == VK_RWIN) return true;");
    expect(script).toContain("if (alt && (vk == VK_TAB || vk == VK_ESCAPE || vk == VK_F4)) return true;");
    expect(script).toContain("if (ctrl && !shift && !alt && vk == VK_ESCAPE) return true;");
    expect(script).toContain("OurWindowIsInFront()");                 // only while the exam window is the one in front
    expect(script).toContain("WaitForExit()");                         // and it stops when the app goes away
    // It must not write keys anywhere or talk to the network.
    for (const forbidden of ["Out-File", "Add-Content", "Set-Content", "WriteAllText", "StreamWriter", "Invoke-WebRequest", "Invoke-RestMethod", "Net.Sockets", "WebClient", "HttpClient", "Start-Process", "-EncodedCommand", "FromBase64String"]) {
      expect(script, forbidden).not.toContain(forbidden);
    }
  });

  it("is started with plain, visible arguments (nothing encoded or hidden)", () => {
    const args = keyGuardArgs("C:\\data\\oriole-keyguard.ps1", 4242, 4242);
    expect(args).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "C:\\data\\oriole-keyguard.ps1", "-AppPid", "4242", "-ParentPid", "4242"]);
    expect(args.join(" ")).not.toMatch(/encoded|base64/i);
  });

  it("is on by default, can be switched off, and is only required when the config says so", () => {
    expect(cfg.blockSystemKeys).toBe(true);
    expect(cfg.requireKeyGuard).toBe(false);
    const off = parseConfig({ startUrl: "https://oriole.school.edu", key: KEY, blockSystemKeys: false, requireKeyGuard: true });
    expect(off.blockSystemKeys).toBe(false);
    expect(off.requireKeyGuard).toBe(true);
  });
});
