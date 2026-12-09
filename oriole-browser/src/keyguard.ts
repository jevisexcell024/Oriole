// Starts and stops the key guard helper (assets/keyguard.ps1) that swallows Alt+Tab, the Windows key (Win+Tab …), Alt+Esc, Alt+F4 and
// Ctrl+Esc while the exam window is in front. Windows handles those keys before any app sees them, so a separate helper is needed.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { keyGuardArgs } from "./policy";

export interface KeyGuard { stop: () => void }

/**
 * Starts the helper. Resolves with a handle once it reports that the keyboard hook is in place, or with null if it could not start
 * (security software can refuse it; the exam then carries on without it unless the config says requireKeyGuard).
 * `scriptSource` is the helper's script text, `workDir` is a folder the app may write to (the script is copied there, because
 * PowerShell can't read a file from inside the app's archive).
 */
export function startKeyGuard(opts: { scriptSource: string; workDir: string; appPid: number; log?: (msg: string) => void }): Promise<KeyGuard | null> {
  const log = opts.log ?? (() => {});
  if (process.platform !== "win32") return Promise.resolve(null);
  const scriptPath = path.join(opts.workDir, "oriole-keyguard.ps1");
  try {
    fs.mkdirSync(opts.workDir, { recursive: true });
    fs.writeFileSync(scriptPath, opts.scriptSource, "utf8");
  } catch (e) { log(`key guard: could not write its script (${(e as Error).message})`); return Promise.resolve(null); }

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn("powershell.exe", keyGuardArgs(scriptPath, opts.appPid, process.pid), { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) { log(`key guard: could not start (${(e as Error).message})`); resolve(null); return; }

    let settled = false;
    const done = (guard: KeyGuard | null) => { if (!settled) { settled = true; resolve(guard); } };
    let out = "", err = "";
    child.stdout?.on("data", (d) => { out += String(d); if (out.includes("KEYGUARD_READY")) { log("key guard: running"); done({ stop: () => { try { child.kill(); } catch { /* already gone */ } } }); } });
    child.stderr?.on("data", (d) => { err += String(d); });
    child.on("error", (e) => { log(`key guard: could not start (${e.message})`); done(null); });
    child.on("exit", (code) => { log(`key guard: stopped (exit ${code})${err ? ` — ${err.trim().slice(0, 300)}` : ""}`); done(null); });
    setTimeout(() => { if (!settled) { log("key guard: did not report ready in time"); try { child.kill(); } catch { /* */ } done(null); } }, 15_000).unref();
  });
}
