// Oriole Exam Browser — the Electron "main" process. It opens the school's Oriole site in a locked window and applies the rules in
// policy.ts. Dev switches (--dev, --smoke, --config=) are honoured ONLY in an unpackaged copy: the installed app ignores them, so
// a student can't start it in a relaxed mode.
import { app, BrowserWindow, Menu, dialog, ipcMain, screen, session, type Session } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  parseConfig, isAllowedNavigation, parseLaunchArg, findLaunchArg, proofFor, blockedShortcut, isExitShortcut, exitPasswordOk,
  displayProblem, allowedPermission, type BrowserConfig,
} from "./policy";
import { ORIOLE_PROTOCOL, ORIOLE_PROOF_HEADER, ORIOLE_UA_TOKEN, ORIOLE_VERSION_HEADER } from "../../shared/orioleBrowser";
import { startKeyGuard, type KeyGuard } from "./keyguard";

const PARTITION = "persist:oriole"; // the app's own storage: sign-in, the saved exam and unsent answers survive restarts
const unpackaged = !app.isPackaged;
const argValue = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const smoke = unpackaged && process.argv.includes("--smoke");
const dev = unpackaged && (process.argv.includes("--dev") || smoke);
const locked = !dev; // kiosk, always-on-top, no developer tools — everything a real exam needs
const version = app.getVersion();

let cfg: BrowserConfig;
let win: BrowserWindow | null = null;
let released = false; // the exam is over: the lock-down is off and the window can be closed
let lastUrl = "";
let showingBlocked = false;
let keyGuard: KeyGuard | null = null; // swallows Alt+Tab, the Windows key … while the exam window is in front (see keyguard.ts)
const stopKeyGuard = () => { keyGuard?.stop(); keyGuard = null; };

function configPath(): string {
  const override = unpackaged ? argValue("config") : undefined;
  if (override) return path.resolve(override);
  return app.isPackaged ? path.join(process.resourcesPath, "config.json") : path.join(__dirname, "..", "config.json");
}

function fail(message: string): never {
  // eslint-disable-next-line no-console
  console.error(message);
  if (!smoke) { try { dialog.showErrorBox("Oriole Exam Browser", message); } catch { /* no UI */ } }
  app.exit(2);
  throw new Error(message);
}

function loadConfig(): BrowserConfig {
  const file = configPath();
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fail(`Could not read ${file}\n\n${(e as Error).message}\n\nAsk your IT team to check the Oriole Exam Browser's config.json.`); }
  try { return parseConfig(raw); } catch (e) { return fail((e as Error).message); }
}

/** Only the app's own two small pages (assets/blocked.html, assets/exit.html) may be shown from the computer's files — never anything else. */
const assetsUrl = pathToFileURL(path.join(__dirname, "..", "assets") + path.sep).href.toLowerCase();
const isOwnAsset = (url: string) => url.toLowerCase().startsWith(assetsUrl);

/** Adds the app's proof to every request to Oriole, and sets the permissions. */
function setUpSession(ses: Session) {
  // The browser's identity, for every request including the background worker's.
  ses.setUserAgent(`${ses.getUserAgent()} ${ORIOLE_UA_TOKEN}/${version}`);
  const origin = new URL(cfg.startUrl).origin;
  ses.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    const headers = { ...details.requestHeaders };
    headers[ORIOLE_VERSION_HEADER] = version;
    headers[ORIOLE_PROOF_HEADER] = proofFor(details.url, cfg.key);
    callback({ requestHeaders: headers });
  });
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => callback(allowedPermission(permission, details.requestingUrl, cfg)));
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowedPermission(permission, requestingOrigin, cfg));
  ses.on("will-download", (event) => event.preventDefault()); // nothing is saved to the computer from an exam
}

function showBlocked(message: string) {
  if (!win) return;
  showingBlocked = true;
  void win.loadFile(path.join(__dirname, "..", "assets", "blocked.html"), { query: { msg: message } });
}

function checkDisplays() {
  if (!win || released) return;
  const problem = locked ? displayProblem(screen.getAllDisplays().length) : null;
  if (problem) showBlocked(problem);
  else if (showingBlocked) { showingBlocked = false; if (lastUrl) void win.loadURL(lastUrl); }
}

function createWindow(startAt: string) {
  win = new BrowserWindow({
    width: 1280, height: 800, show: !smoke, backgroundColor: "#688961" /* the opening animation's first colour: no dark flash before it plays */, autoHideMenuBar: true,
    title: "Oriole Exam Browser",
    fullscreen: locked, kiosk: locked, alwaysOnTop: locked,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), partition: PARTITION,
      contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !locked, spellcheck: false,
    },
  });
  const wc = win.webContents;
  Menu.setApplicationMenu(null);
  if (locked) {
    win.setAlwaysOnTop(true, "screen-saver");
    win.setContentProtection(true); // blocks screenshots and screen recording of this window
    // If something takes the focus away, take it straight back (but not while the staff exit prompt is open).
    win.on("blur", () => { if (!released && !exitWin && win && !win.isDestroyed()) { win.show(); win.focus(); } });
    win.on("close", (e) => { if (!released) e.preventDefault(); }); // Alt+F4 and friends do nothing until the exam is over
  }

  // Only the school's own Oriole site (and the sign-in sites in the config) may ever be shown; no new windows.
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  const guard = (e: Electron.Event, url: string) => { if (!isAllowedNavigation(url, cfg) && !isOwnAsset(url)) e.preventDefault(); };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  wc.on("did-navigate", (_e, url) => { if (isAllowedNavigation(url, cfg)) lastUrl = url; });
  wc.on("did-navigate-in-page", (_e, url) => { if (isAllowedNavigation(url, cfg)) lastUrl = url; });

  // Keys, before the page sees them.
  wc.on("before-input-event", (event, input) => {
    const key = { type: input.type, key: input.key, control: input.control, alt: input.alt, shift: input.shift, meta: input.meta };
    if (isExitShortcut(key)) { event.preventDefault(); if (locked && !released) askToExit(); return; }
    if (locked && blockedShortcut(key)) event.preventDefault();
  });

  lastUrl = startAt;
  if (smoke) {
    wc.on("did-finish-load", async () => {
      try {
        const info = await wc.executeJavaScript("({ title: document.title, ua: navigator.userAgent, bridge: !!(window.orioleBrowser && window.orioleBrowser.isOrioleBrowser), version: window.orioleBrowser && window.orioleBrowser.version })");
        // Try to leave: open a new window and navigate to another site. Neither may happen.
        const before = wc.getURL();
        await wc.executeJavaScript("(function () { try { window.open('https://example.com/'); } catch (e) {} setTimeout(function () { location.href = 'https://example.com/'; }, 0); })()");
        await new Promise((r) => setTimeout(r, 1500));
        info.stayedPut = wc.getURL() === before;
        info.windowCount = BrowserWindow.getAllWindows().length;
        // eslint-disable-next-line no-console
        console.log("SMOKE_RESULT:" + JSON.stringify(info));
        app.exit(0);
      } catch (e) { console.error("SMOKE_ERROR:" + (e as Error).message); app.exit(1); }
    });
    setTimeout(() => { console.error("SMOKE_ERROR:timeout"); app.exit(1); }, 25_000).unref();
  }
  void win.loadURL(startAt);
  win.on("closed", () => { win = null; });
  checkDisplays();
}

/** Staff-only way out during an exam: a small window that asks for the exit password. */
let exitWin: BrowserWindow | null = null;
function askToExit() {
  if (exitWin || !win) return;
  exitWin = new BrowserWindow({
    parent: win, modal: true, width: 420, height: 230, resizable: false, minimizable: false, maximizable: false, frame: false,
    alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false },
  });
  void exitWin.loadFile(path.join(__dirname, "..", "assets", "exit.html"));
  exitWin.on("closed", () => { exitWin = null; });
}

ipcMain.on("oriole:version", (e) => { e.returnValue = version; });
ipcMain.handle("oriole:exit", (e, password: unknown) => {
  if (!exitWin || e.sender !== exitWin.webContents) return false; // only the exit window may ask
  if (!exitPasswordOk(String(password ?? ""), cfg.exitPasswordHash)) return false;
  released = true;
  app.quit();
  return true;
});
ipcMain.on("oriole:cancel-exit", (e) => { if (exitWin && e.sender === exitWin.webContents) exitWin.close(); });
// The Oriole page says the exam is over (the result or receipt page): let go of the lock-down so the student can close the window.
ipcMain.on("oriole:finished", (e) => {
  const from = e.senderFrame?.url ?? "";
  if (!win || e.sender !== win.webContents || !isAllowedNavigation(from, cfg)) return;
  released = true;
  stopKeyGuard(); // the exam is over: Alt+Tab and the Windows key work again
  win.setAlwaysOnTop(false);
  win.setContentProtection(false);
  win.setKiosk(false);
  win.setFullScreen(false);
});

function openLink(arg: string | undefined) {
  const target = arg ? parseLaunchArg(arg, cfg) : null;
  if (target && win && !released) { void win.loadURL(target); win.show(); win.focus(); }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => { openLink(findLaunchArg(argv)); if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  // Registers oriole:// links with Windows — only for the installed app (a development run must not change the computer's settings).
  if (app.isPackaged) app.setAsDefaultProtocolClient(ORIOLE_PROTOCOL);
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => {
    cfg = loadConfig();
    setUpSession(session.fromPartition(PARTITION));
    screen.on("display-added", checkDisplays);
    screen.on("display-removed", checkDisplays);
    const launch = parseLaunchArg(findLaunchArg(process.argv) ?? "", cfg);
    createWindow(launch ?? cfg.startUrl);
    // Alt+Tab and the Windows key are handled by Windows before any app sees them, so a small helper swallows them (locked mode only).
    if (locked && cfg.blockSystemKeys) {
      void (async () => {
        let source = "";
        try { source = fs.readFileSync(path.join(__dirname, "..", "assets", "keyguard.ps1"), "utf8"); } catch { /* missing: handled below */ }
        keyGuard = source ? await startKeyGuard({ scriptSource: source, workDir: path.join(app.getPath("userData"), "keyguard"), appPid: process.pid, log: (m) => console.log(m) }) : null;
        if (!keyGuard && cfg.requireKeyGuard && !released) showBlocked("This exam needs the keyboard guard, and it could not start on this computer. Please ask your IT team.");
      })();
    }
  });
  app.on("before-quit", stopKeyGuard);
}
// (Nothing here ever calls shell.openExternal: the exam can't open other programs, and new windows are refused above.)
