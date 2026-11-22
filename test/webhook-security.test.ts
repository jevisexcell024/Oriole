import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import dns from "node:dns/promises";
import https from "node:https";
import { assertSafeWebhookUrl, postWebhook, webhookUrlShapeOk } from "../server/security.ts";

afterEach(() => vi.restoreAllMocks());

describe("outbound webhook policy", () => {
  it.each(["127.0.0.1", "[::ffff:7f00:1]", "[fe90::1]", "198.18.0.1"])("rejects non-public address %s", (host) => {
    expect(webhookUrlShapeOk(`https://${host}/webhook`)).toBe(false);
  });

  it("rejects a hostname with any private resolution", async () => {
    vi.spyOn(dns, "lookup").mockImplementation(async () => [
      { address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 },
    ]);
    expect(await assertSafeWebhookUrl("https://hooks.example/webhook")).toBe(false);
  });

  it("pins the checked address, keeps the TLS hostname, and returns redirect status without another request", async () => {
    vi.spyOn(dns, "lookup").mockImplementation(async () => [{ address: "8.8.8.8", family: 4 }]);
    const socket = Object.assign(new EventEmitter(), { end: vi.fn() });
    const send = vi.spyOn(https, "request").mockImplementation(((url: URL, options: https.RequestOptions, onResponse: Function) => {
      expect(url.hostname).toBe("hooks.example");
      const resolved = vi.fn();
      (options.lookup as Function)("hooks.example", {}, resolved);
      expect(resolved).toHaveBeenCalledWith(null, "8.8.8.8", 4);
      (options.lookup as Function)("hooks.example", { all: true }, resolved);
      expect(resolved).toHaveBeenLastCalledWith(null, [{ address: "8.8.8.8", family: 4 }]);
      onResponse({ statusCode: 302, destroy: vi.fn() });
      return socket;
    }) as typeof https.request);
    expect(await postWebhook("https://hooks.example/webhook", {}, "{}")).toBe(302);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
