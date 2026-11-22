// End-to-end check, no human needed: starts a tiny web server, launches the real app (hidden, in --smoke mode) against it, and checks
//   1. the page loaded and the app's bridge is visible to the page (window.orioleBrowser),
//   2. the browser's user-agent carries "OrioleBrowser/<version>",
//   3. every request carried the version header and a proof that matches SHA-256(address + key).
// Run:  npm run smoke
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KEY = "smoke-test-key-0123456789";
const seen = [];

const server = http.createServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers });
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>Oriole smoke test</title><body>hello</body>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const cfgFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oriole-smoke-")), "config.json");
fs.writeFileSync(cfgFile, JSON.stringify({ startUrl: `http://127.0.0.1:${port}/`, key: KEY, extraAllowedHosts: [] }));

const child = spawn(electronPath, [root, "--smoke", `--config=${cfgFile}`], { stdio: ["ignore", "pipe", "pipe"] });
let out = "", err = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (err += d));
const code = await new Promise((r) => child.on("exit", r));
server.close();

const fail = (msg) => { console.error("SMOKE FAILED: " + msg + (err ? "\n--- stderr ---\n" + err.slice(-1500) : "")); process.exit(1); };
if (code !== 0) fail(`the app exited with code ${code}`);
const line = out.split(/\r?\n/).find((l) => l.startsWith("SMOKE_RESULT:"));
if (!line) fail("the app printed no result");
const info = JSON.parse(line.slice("SMOKE_RESULT:".length));

if (info.title !== "Oriole smoke test") fail(`the page did not load (title: ${info.title})`);
if (!info.bridge) fail("the page can't see window.orioleBrowser");
if (!/OrioleBrowser\/\d+\.\d+\.\d+/.test(info.ua)) fail(`user-agent has no OrioleBrowser token: ${info.ua}`);
if (info.stayedPut !== true) fail("the app navigated away to another website");
if (info.windowCount !== 1) fail(`a new window was opened (${info.windowCount} windows)`);
if (!seen.length) fail("the server received no requests");
for (const s of seen) {
  const url = `http://127.0.0.1:${port}${s.url}`;
  const want = crypto.createHash("sha256").update(url + KEY).digest("hex");
  if (!s.headers["x-oriole-browser"]) fail(`request ${s.url} had no x-oriole-browser header`);
  if (s.headers["x-oriole-proof"] !== want) fail(`request ${s.url} had the wrong proof`);
}
console.log(`SMOKE OK — page loaded, bridge present (version ${info.version}), ${seen.length} request(s) all carried a valid proof, and an attempt to open another site / a new window was refused.`);
