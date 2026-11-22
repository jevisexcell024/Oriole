import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import https from "node:https";
import type { Request, Response, NextFunction } from "express";
import dns from "node:dns/promises";
import net from "node:net";
import { env } from "./env.ts";

/** CSRF defence for the cookie-authenticated API, on top of SameSite=Lax cookies: a state-changing
 *  request (POST/PUT/PATCH/DELETE) that a browser sends from ANOTHER site is refused. Browsers always
 *  attach an Origin header to those, so a mismatch is a cross-site request. Requests with no Origin
 *  (curl, server-to-server, same-site navigations) can't be forged by another website, so they pass.
 *  Allowed origins: this server's own host, the configured APP_URL, and — outside production only —
 *  localhost (the Vite dev proxy rewrites Host). */
export function sameOriginGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  let host = "", hostname = "";
  try { const u = new URL(origin); host = u.host; hostname = u.hostname; } catch { /* "null" or malformed → refused below */ }
  const allowed = new Set([req.headers.host, req.headers["x-forwarded-host"] as string | undefined, new URL(env.appUrl).host]);
  const localDev = !env.isProd && (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]");
  if (host && (allowed.has(host) || localDev)) return next();
  res.status(403).json({ error: "Cross-site request blocked." });
}

/** The only places a page may load SCRIPTS from, besides this site itself: the Monaco code editor is fetched from this CDN. Any
 *  other host is refused, so a script injected into a page can't pull in code from somewhere else. (public/.htaccess repeats
 *  this list — keep the two in step.) */
export const SCRIPT_CDN_HOSTS = ["https://cdn.jsdelivr.net"] as const;

// Security headers (HSTS, no-sniff, frameguard, referrer policy, …) plus an
// explicit Content-Security-Policy tuned for this SPA:
//  - 'unsafe-eval' is required by the Monaco code editor (and WebAssembly);
//  - 'unsafe-inline' covers React's inline style={{…}} attributes, the small
//    theme script in index.html and the Tailwind/Google-Fonts stylesheet;
//  - scripts may only come from this site and the CDN listed above; styles, fonts and images
//    may still come from any https host (Google Fonts, map tiles).
// object-src/base-uri are locked down. Owning the CSP here means we override
// any stricter default the host/proxy injects (which was blocking eval).
export const securityHeaders = helmet({
  // helmet's HSTS default omits `preload`, which leaves a visitor's very first
  // request (before their browser has ever received this header over HTTPS)
  // vulnerable to SSL-stripping. `preload: true` adds the directive that's a
  // prerequisite for submitting the domain to hstspreload.org's browser-baked
  // preload list — but adding the header alone does NOT submit or enroll the
  // domain. That's a manual, deliberate step (see hstspreload.org) that should
  // only be done once every subdomain of the deployed domain is confirmed to
  // serve HTTPS permanently — removal from browsers' baked-in lists takes months.
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'", "data:", "blob:", "https:"],
      scriptSrc: ["'self'", "'unsafe-eval'", "'unsafe-inline'", ...SCRIPT_CDN_HOSTS],
      styleSrc: ["'self'", "'unsafe-inline'", "https:"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      fontSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https:", "wss:"],
      workerSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"], // block clickjacking (no embedding in iframes)
      formAction: ["'self'"],     // forms can only post back to our own origin
    },
  },
});

// Permissions-Policy — explicitly ALLOW the browser features this app legitimately uses
// itself (geolocation for geofencing, camera/microphone for proctoring), scoped to our
// own origin only (no third party ever needs them — matches the CSP's frameAncestors
// 'none' / no-embedding stance). Several hosts (shared cPanel/LiteSpeed stacks especially)
// inject a locked-down default Permissions-Policy that silently disables these features —
// the browser never even shows a permission prompt, it just refuses outright — so this
// must be set explicitly to override that, not merely omitted. Mirrored in public/.htaccess
// for the same "override whatever the host injects" reason the CSP is set in both places.
export function permissionsPolicy(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Permissions-Policy", "geolocation=(self), camera=(self), microphone=(self)");
  next();
}

// Limiter for credential endpoints — blunts brute-force / credential stuffing.
// Keyed by the ACCOUNT (email) being accessed, NOT by IP. A whole class logging in
// from one shared campus/office network (a single public IP behind NAT) would
// otherwise share one bucket and get "Too many attempts" on their first try. Keying
// by email also makes brute-forcing a single account *stronger* (capped across every
// IP). Requests without an email fall back to a per-IP key.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT ?? 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
  validate: false, // custom (non-IP) key — skip the built-in IPv6/proxy key validators
  keyGenerator: (req) => {
    const r = req as { body?: { email?: unknown }; ip?: string };
    const email = typeof r.body?.email === "string" ? r.body.email.trim().toLowerCase() : "";
    return email ? `auth:${email}` : `auth-ip:${r.ip ?? "unknown"}`;
  },
});

/** Which budget a request counts against: its signed-in session, or its IP address.
 *  The session cookie is only believed once its signature checks out. Counting by the raw cookie text meant a request carrying
 *  any made-up cookie got a brand-new budget every time, so the limit could be dodged by changing that text. */
export function apiRateKey(cookies: Record<string, string> | undefined, ip: string | undefined): string {
  const tenant = cookies?.orcalis_session;
  if (tenant) {
    try {
      const p = jwt.verify(tenant, env.jwtSecret) as { sub?: string; sid?: string };
      if (p.sub) return `sess:${p.sid ?? p.sub}`;
    } catch { /* not a real session: counted by IP below */ }
  }
  const superAdmin = cookies?.orcalis_superadmin_session;
  if (superAdmin) {
    try {
      const p = jwt.verify(superAdmin, env.superAdminJwtSecret) as { sub?: string; sid?: string };
      if (p.sub) return `sa:${p.sid ?? p.sub}`;
    } catch { /* not a real session: counted by IP below */ }
  }
  return `ip:${ip ?? "unknown"}`;
}

// Generous global limiter for the rest of the API — stops runaway clients without
// getting in the way of normal use (exam sessions poll frequently). Keyed by SESSION
// when signed in, so each user gets their own budget; many students behind one campus
// IP won't collectively trip a single per-IP limit. Anonymous traffic falls back to IP.
// Also recognizes the Super Admin session cookie — without this, authenticated
// super-admin traffic would fall into the shared anonymous per-IP bucket instead
// of getting its own budget like every other authenticated actor class.
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT ?? 600),
  standardHeaders: true,
  legacyHeaders: false,
  validate: false,
  keyGenerator: (req) => {
    const r = req as { cookies?: Record<string, string>; ip?: string };
    return apiRateKey(r.cookies, r.ip);
  },
});

/** A cap on FAILED sign-ins per IP address, on top of the per-account limit above. The per-account limit alone lets one computer try
 *  one password against any number of different accounts (password spraying). Only failures count (a successful sign-in doesn't use
 *  up the budget), and the default is high enough that a whole class sharing one campus IP, with a few typos each, is not affected. */
export const ipFailureLimiter = (max: number) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // only responses with an error status count
  message: { error: "Too many failed sign-in attempts from this network. Please wait a few minutes and try again." },
  validate: false,
  keyGenerator: (req) => `login-fail-ip:${(req as { ip?: string }).ip ?? "unknown"}`,
});
export const loginFailureLimiter = ipFailureLimiter(Number(process.env.AUTH_IP_FAILURE_LIMIT ?? 300));
export const superAdminFailureLimiter = ipFailureLimiter(Number(process.env.SUPER_ADMIN_IP_FAILURE_LIMIT ?? 40));

// Same shape/rationale as authLimiter above, but a fully separate bucket for
// Super Admin login — a shared limiter would mean a credential-stuffing burst
// against tenant logins could exhaust the budget super-admin login itself
// relies on, or vice versa.
export const superAdminAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.SUPER_ADMIN_AUTH_RATE_LIMIT ?? 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
  validate: false,
  keyGenerator: (req) => {
    const r = req as { body?: { email?: unknown }; ip?: string };
    const email = typeof r.body?.email === "string" ? r.body.email.trim().toLowerCase() : "";
    return email ? `superadmin-auth:${email}` : `superadmin-auth-ip:${r.ip ?? "unknown"}`;
  },
});

// Public, unauthenticated "Request Access" form (new-tenant signup intake) —
// a much tighter per-IP budget than the general apiLimiter above, since this
// endpoint has no session to key by and writes a new row on every call.
export const tenantRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.TENANT_REQUEST_RATE_LIMIT ?? 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please wait a while and try again, or email us directly." },
  validate: false,
  keyGenerator: (req) => `tenant-request-ip:${(req as { ip?: string }).ip ?? "unknown"}`,
});

// Strict limiter for the 2FA code step. TOTP exposes only ~3 valid codes per window
// and backup codes are bcrypt-checked, so this endpoint must resist online brute
// force. Keyed by the short-lived pending-2FA cookie (per login attempt), else IP.
export const twoFaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.TWOFA_RATE_LIMIT ?? 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
  validate: false,
  keyGenerator: (req) => {
    const r = req as { cookies?: Record<string, string>; ip?: string };
    const tok = r.cookies?.orcalis_2fa;
    return tok ? `2fa:${tok.slice(0, 32)}` : `2fa-ip:${r.ip ?? "unknown"}`;
  },
});

// ── Maintenance-mode gate ────────────────────────────────────────────────
// Pure path check, kept separate from the middleware itself (server/index.ts,
// which calls app.listen() at import time and so can't be imported in tests)
// so the one part most likely to have an off-by-one/prefix bug — "which paths
// stay reachable while everything else 503s" — is directly unit-testable.
// Super Admin routes must ALWAYS pass (otherwise turning maintenance mode
// back off would be impossible), and the public status page must keep
// working so visitors can see the platform is intentionally down.
function isUnderPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + "/");
}
export function isMaintenanceExempt(path: string): boolean {
  return isUnderPrefix(path, "/api/super-admin") || isUnderPrefix(path, "/api/status") || isUnderPrefix(path, "/api/tenant-requests");
}

// ── SSRF guard for outbound webhook URLs ────────────────────────────────────
// Webhooks let an admin make the server issue an HTTP request, which is an SSRF
// vector (internal services, cloud metadata at 169.254.169.254, etc.). We require
// https and reject any host that is — or DNS-resolves to — a private/loopback/
// link-local/reserved address.
export function isPrivateIp(ip: string): boolean {
  let addr = ip.toLowerCase();
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped IPv6
  if (mapped) addr = mapped[1];
  if (net.isIPv4(addr)) {
    const o = addr.split(".").map(Number);
    return (
      o[0] === 0 || o[0] === 10 || o[0] === 127 ||
      (o[0] === 169 && o[1] === 254) ||            // link-local incl. cloud metadata
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 100 && o[1] >= 64 && o[1] <= 127)  // CGNAT
    );
  }
  return addr === "::1" || addr === "::" || addr.startsWith("fe80") || addr.startsWith("fc") || addr.startsWith("fd");
}

/** Synchronous shape check: https only + not a literal private IP / internal name. */
export function webhookUrlShapeOk(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (net.isIP(host) && isPrivateIp(host)) return false;
  return true;
}

/** Name lookup used when actually connecting to a webhook: it refuses private/loopback/link-local addresses at the moment of
 *  connecting, using the very answer it then connects to. (Checking earlier and connecting later left a gap in which a DNS name
 *  could be switched to an internal address.) */
export const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, family: options?.family }).then(
    (addrs) => {
      if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
        callback(Object.assign(new Error("Blocked: that address is not public."), { code: "EBLOCKED" }) as NodeJS.ErrnoException, "", 0);
        return;
      }
      if (options?.all) callback(null, addrs);
      else callback(null, addrs[0].address, addrs[0].family);
    },
    (err: NodeJS.ErrnoException) => callback(err, "", 0),
  );
};

/** POST a webhook and return the HTTP status. https only; connects only to public addresses (see safeLookup); never follows a
 *  redirect (a redirect could point at an internal address) — a 3xx is simply returned as the status. */
export function postWebhook(rawUrl: string, headers: Record<string, string>, body: string, timeoutMs = 8000): Promise<number> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try { u = new URL(rawUrl); } catch (e) { reject(e); return; }
    if (u.protocol !== "https:") { reject(new Error("Webhook URLs must use https.")); return; }
    const req = https.request({
      method: "POST",
      hostname: u.hostname.replace(/^\[|\]$/g, ""),
      port: u.port || 443,
      path: u.pathname + u.search,
      headers: { ...headers, "Content-Length": String(Buffer.byteLength(body)) },
      lookup: safeLookup,
      timeout: timeoutMs,
    }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("timeout", () => req.destroy(new Error("Webhook timed out.")));
    req.on("error", reject);
    req.end(body);
  });
}

/** Full check: shape + DNS resolution to public addresses (mitigates rebinding). */
export async function assertSafeWebhookUrl(raw: string): Promise<boolean> {
  if (!webhookUrlShapeOk(raw)) return false;
  const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return true; // literal IP already validated public above
  try {
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}
