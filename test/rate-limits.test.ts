import { afterAll, beforeAll, expect, it } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import type { Server } from "node:http";
import { issuePending2fa } from "../server/auth.ts";
import { issuePendingSuperAdmin2fa } from "../server/superAdminAuth.ts";

let server: Server;
let base: string;
beforeAll(async () => {
  process.env.TWOFA_RATE_LIMIT = "1";
  const { twoFaLimiter, superAdminTwoFaLimiter } = await import("../server/security.ts");
  delete process.env.TWOFA_RATE_LIMIT;
  const app = express();
  app.use(cookieParser());
  app.get("/tenant", twoFaLimiter, (_req, res) => { res.sendStatus(204); });
  app.get("/platform", superAdminTwoFaLimiter, (_req, res) => { res.sendStatus(204); });
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const cookieFor = (issue: typeof issuePending2fa, subject: string) => {
  let cookie = "";
  issue({ cookie: (name: string, value: string) => { cookie = `${name}=${value}`; } } as never, subject);
  return cookie;
};
const status = async (route: string, cookie: string) =>
  (await fetch(`${base}/${route}`, { headers: { cookie } })).status;

it("keeps anonymous and tenant account budgets separate", async () => {
  expect(await status("tenant", "")).toBe(204);
  expect(await status("tenant", "")).toBe(429);
  const first = cookieFor(issuePending2fa, "candidate-one");
  const second = cookieFor(issuePending2fa, "candidate-two");
  expect(await status("tenant", first)).toBe(204);
  expect(await status("tenant", first)).toBe(429);
  expect(await status("tenant", second)).toBe(204);
});

it("keys platform verification to the verified platform challenge", async () => {
  const challenge = cookieFor(issuePendingSuperAdmin2fa, "platform-one");
  expect(await status("platform", challenge)).toBe(204);
  expect(await status("platform", challenge + "; orcalis_2fa=unrelated")).toBe(429);
});
