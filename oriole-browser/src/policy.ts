// The Oriole Exam Browser's rules, as plain functions with no Electron in them, so they can be tested without opening a window
// (see test/oriole-browser-policy.test.ts in the main project). main.ts applies them.
import crypto from "node:crypto";
import { ORIOLE_PROTOCOL, orioleProofInput } from "../../shared/orioleBrowser";

/** What the school sets when it builds the app (config.json — see config.example.json). */
export interface BrowserConfig {
  /** Where the app opens: the school's Oriole address, e.g. https://oriole.school.edu */
  startUrl: string;
  /** The secret that proves requests come from this app. Must equal ORIOLE_BROWSER_KEY on the server. */
  key: string;
  /** SHA-256 (hex) of the password that lets staff quit the app during an exam. Without it nobody can quit until the exam is over. */
  exitPasswordHash?: string;
  /** Other https sites the app may open as pages, e.g. the Microsoft sign-in (login.microsoftonline.com). */
  extraAllowedHosts: string[];
  /** Swallow Alt+Tab, the Windows key (and so Win+Tab), Alt+Esc, Alt+F4 and Ctrl+Esc while the exam window is in front. On by default. */
  blockSystemKeys: boolean;
  /** If true, the exam does not start unless that key guard is running. Off by default: some computers' security software blocks it. */
  requireKeyGuard: boolean;
}

const isLocalHost = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** Checks a config read from config.json and fills in the gaps. Throws a message an IT person can act on. */
export function parseConfig(raw: unknown): BrowserConfig {
  const c = (raw ?? {}) as Record<string, unknown>;
  const startUrl = typeof c.startUrl === "string" ? c.startUrl.trim() : "";
  let u: URL;
  try { u = new URL(startUrl); } catch { throw new Error('config.json: "startUrl" must be the full address of your Oriole site, for example https://oriole.school.edu'); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocalHost(u.hostname))) {
    throw new Error('config.json: "startUrl" must start with https:// (plain http is only allowed for localhost while testing)');
  }
  const key = typeof c.key === "string" ? c.key.trim() : "";
  if (key.length < 16) throw new Error('config.json: "key" is missing or too short — use at least 16 random characters, the same value as ORIOLE_BROWSER_KEY on the server');
  const hash = typeof c.exitPasswordHash === "string" ? c.exitPasswordHash.trim().toLowerCase() : "";
  if (hash && !/^[0-9a-f]{64}$/.test(hash)) throw new Error('config.json: "exitPasswordHash" must be a 64-character SHA-256 hex value (see README: how to make one)');
  const extra = Array.isArray(c.extraAllowedHosts) ? c.extraAllowedHosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean) : [];
  return { startUrl: u.toString(), key, exitPasswordHash: hash || undefined, extraAllowedHosts: extra, blockSystemKeys: c.blockSystemKeys !== false, requireKeyGuard: c.requireKeyGuard === true };
}

/** May the app show this address as a page? Only the school's own Oriole site, and any extra https sites listed in the config. */
export function isAllowedNavigation(url: string, cfg: Pick<BrowserConfig, "startUrl" | "extraAllowedHosts">): boolean {
  let u: URL, start: URL;
  try { u = new URL(url); start = new URL(cfg.startUrl); } catch { return false; }
  if (u.origin === start.origin) return true;
  return u.protocol === "https:" && cfg.extraAllowedHosts.includes(u.hostname.toLowerCase());
}

/** The address inside an `oriole://open?url=…` link, if it is an Oriole page this app is allowed to open; otherwise null. */
export function parseLaunchArg(arg: string, cfg: Pick<BrowserConfig, "startUrl" | "extraAllowedHosts">): string | null {
  let u: URL;
  try { u = new URL(arg); } catch { return null; }
  if (u.protocol !== `${ORIOLE_PROTOCOL}:`) return null;
  const target = u.searchParams.get("url");
  if (!target) return null;
  // Only the school's own site: a link must never be able to make the app open someone else's page.
  try { return new URL(target).origin === new URL(cfg.startUrl).origin ? new URL(target).toString() : null; } catch { return null; }
}

/** Finds an `oriole://` link in the command-line arguments the app was started with. */
export function findLaunchArg(argv: string[]): string | undefined {
  return argv.find((a) => a.toLowerCase().startsWith(`${ORIOLE_PROTOCOL}://`));
}

/** The proof sent with every request: SHA-256 of the request's address followed by the key (see shared/orioleBrowser.ts). */
export function proofFor(requestUrl: string, key: string): string {
  return crypto.createHash("sha256").update(orioleProofInput(requestUrl, key), "utf8").digest("hex");
}

/** A key press as Electron reports it before the page sees it. */
export interface KeyInput { type: string; key: string; control: boolean; alt: boolean; shift: boolean; meta: boolean }

/** Why this key press must be stopped, or null if it is fine. Stops the ways out of the exam that the browser itself offers. */
export function blockedShortcut(i: KeyInput): string | null {
  if (i.type !== "keyDown" && i.type !== "rawKeyDown") return null;
  const k = i.key.toLowerCase();
  const ctrl = i.control || i.meta;
  if (k === "f12") return "developer tools";
  if (k === "f11") return "full-screen toggle";
  if (i.alt && (k === "arrowleft" || k === "arrowright")) return "history navigation";
  if (ctrl && i.shift && ["i", "j", "c", "k"].includes(k)) return "developer tools";
  if (ctrl && i.shift && ["n", "t", "w", "o", "delete"].includes(k)) return "browser windows / tabs";
  if (ctrl && !i.shift && !i.alt && ["u", "p", "s", "o", "n", "t", "w", "d", "h", "j", "l", "tab"].includes(k)) return "a browser command";
  if (ctrl && k === "tab") return "tab switching";
  return null;
}

/** Ctrl + Alt + Shift + Q asks for the staff exit password. */
export function isExitShortcut(i: KeyInput): boolean {
  return (i.type === "keyDown" || i.type === "rawKeyDown") && i.key.toLowerCase() === "q" && i.control && i.alt && i.shift;
}

const EXIT_SCRYPT_PREFIX = "scrypt";
const EXIT_SCRYPT_N = 1 << 14;
const EXIT_SCRYPT_R = 8;
const EXIT_SCRYPT_P = 1;
const EXIT_SCRYPT_KEYLEN = 32;
const EXIT_SCRYPT_SALT_BYTES = 16;

export function hashExitPassword(password: string): string {
  const salt = crypto.randomBytes(EXIT_SCRYPT_SALT_BYTES);
  const derived = crypto.scryptSync(password, salt, EXIT_SCRYPT_KEYLEN, {
    N: EXIT_SCRYPT_N,
    r: EXIT_SCRYPT_R,
    p: EXIT_SCRYPT_P,
  });
  return `${EXIT_SCRYPT_PREFIX}$${EXIT_SCRYPT_N}$${EXIT_SCRYPT_R}$${EXIT_SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** Does this password match the configured hash? Always false when no exit password was configured. */
export function exitPasswordOk(password: string, hash: string | undefined): boolean {
  if (!hash || typeof password !== "string" || password.length === 0) return false;

  const parts = hash.split("$");
  if (parts.length === 6 && parts[0] === EXIT_SCRYPT_PREFIX) {
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const saltHex = parts[4];
    const expectedHex = parts[5];
    if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(expectedHex, "hex");
    const actual = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  // Backward compatibility: legacy unsalted SHA-256 hex hash.
  const a = Buffer.from(crypto.createHash("sha256").update(password, "utf8").digest("hex"));
  const b = Buffer.from(hash.toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Keys Windows handles before any app sees them (Alt+Tab, the Windows key …) ──
// Chromium can't stop these, so a small helper (assets/keyguard.ps1, started by keyguard.ts) watches the keyboard and swallows them —
// only while the Oriole window is the one in front. The rules below are what it must do; the helper repeats them in C#, and
// test/oriole-browser-policy.test.ts checks that the two lists agree.

/** Windows virtual-key codes the helper cares about. */
export const VK = { TAB: 0x09, ESCAPE: 0x1b, F4: 0x73, LWIN: 0x5b, RWIN: 0x5c } as const;

export interface SystemKey { vkCode: number; alt: boolean; ctrl: boolean; shift: boolean }

/** Why this system key must be swallowed, or null to let it through. Task Manager (Ctrl+Shift+Esc) is deliberately NOT blocked: it is
 *  the way out if anything ever goes wrong, and Ctrl+Alt+Del can't be blocked by any program. */
export function swallowSystemKey(k: SystemKey): string | null {
  if (k.vkCode === VK.LWIN || k.vkCode === VK.RWIN) return "the Windows key (Start menu, Win+Tab, and every Win+ shortcut)";
  if (k.alt && k.vkCode === VK.TAB) return "Alt+Tab (switching programs)";
  if (k.alt && k.vkCode === VK.ESCAPE) return "Alt+Esc (switching programs)";
  if (k.alt && k.vkCode === VK.F4) return "Alt+F4 (closing the window)";
  if (k.ctrl && !k.shift && !k.alt && k.vkCode === VK.ESCAPE) return "Ctrl+Esc (Start menu)";
  return null;
}

/** The command line for the key-guard helper: it watches the keyboard while the app's window (appPid) is in front, and quits by itself
 *  when the app (parentPid) is gone. Plain, visible arguments — nothing hidden or encoded. */
export function keyGuardArgs(scriptPath: string, appPid: number, parentPid: number): string[] {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath, "-AppPid", String(appPid), "-ParentPid", String(parentPid)];
}

/** Exams are taken on ONE screen: a second display lets someone read from another screen. Returns the message to show, or null. */
export function displayProblem(displayCount: number): string | null {
  return displayCount > 1
    ? "A second screen is connected. Disconnect the extra monitor or projector (or switch the display to \"Show only on 1\") to continue the exam."
    : null;
}

/** What the page may ask the computer for. The camera and microphone are allowed without a prompt (so no pop-up can steal focus). */
const ALLOWED_PERMISSIONS = new Set(["media", "geolocation", "fullscreen", "clipboard-sanitized-write", "mediaKeySystem"]);
export function allowedPermission(permission: string, requestingUrl: string, cfg: Pick<BrowserConfig, "startUrl" | "extraAllowedHosts">): boolean {
  return ALLOWED_PERMISSIONS.has(permission) && isAllowedNavigation(requestingUrl, cfg);
}
