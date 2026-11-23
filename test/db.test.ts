import { describe, it, expect, beforeAll, afterAll } from "vitest";

// Exercise the real storage layer against an in-memory PGlite instance — the
// same code path (CREATE TABLE, jsonb upsert/read/remove) that runs on managed
// Postgres in production.
process.env.PGLITE_DIR = "memory://";
delete process.env.DATABASE_URL;

let db: typeof import("../server/db.ts")["db"];
let snapshotStore: typeof import("../server/db.ts")["snapshotStore"];
let auditStore: typeof import("../server/db.ts")["auditStore"];
let emailStore: typeof import("../server/db.ts")["emailStore"];
let proctorStore: typeof import("../server/db.ts")["proctorStore"];
let answerStore: typeof import("../server/db.ts")["answerStore"];
let reliabilityStore: typeof import("../server/db.ts")["reliabilityStore"];
let reliabilityRollupStore: typeof import("../server/db.ts")["reliabilityRollupStore"];
let dumpAll: typeof import("../server/db.ts")["dumpAll"];

// PGlite's WASM cold-start + the full CREATE TABLE/INDEX migration in initDb()
// genuinely takes ~11-12s on some machines, past vitest's default 10s hook timeout.
beforeAll(async () => {
  const mod = await import("../server/db.ts");
  db = mod.db;
  snapshotStore = mod.snapshotStore;
  auditStore = mod.auditStore;
  emailStore = mod.emailStore;
  proctorStore = mod.proctorStore;
  answerStore = mod.answerStore;
  reliabilityStore = mod.reliabilityStore;
  reliabilityRollupStore = mod.reliabilityRollupStore;
  dumpAll = mod.dumpAll;
  await mod.initDb();
}, 30000);

afterAll(async () => { await db.close(); });

describe("storage layer", () => {
  it("initializes the embedded backend", () => {
    expect(db.backendKind()).toBe("pglite");
  });

  it("answers a readiness ping", async () => {
    await expect(db.ping()).resolves.toBeUndefined();
  });

  it("ensures a tenant and its org-settings row exist after init", () => {
    // OrgSettings.id is no longer the literal constant "org" — the tenant
    // retrofit's boot-time migration renames it to the owning tenant's id
    // (server/db.ts). See test/tenant-isolation.test.ts for the isolation
    // behavior this enables.
    expect(db.data.tenants.length).toBe(1);
    const tenantId = db.data.tenants[0].id;
    expect(db.data.settings.find((s) => s.id === tenantId)).toBeTruthy();
  });

  it("persists and reads back a row via upsert + read", async () => {
    const user = { id: "test_u1", email: "t@x.com", name: "Test User", role: "candidate", passwordHash: "x" } as unknown as typeof db.data.users[number];
    await db.upsert("users", user);
    // Wipe the in-memory mirror and reload from storage to prove durability.
    db.data.users = [];
    await db.read();
    expect(db.data.users.find((u) => u.id === "test_u1")?.email).toBe("t@x.com");
  });

  it("removes a row", async () => {
    await db.remove("users", "test_u1");
    db.data.users = [];
    await db.read();
    expect(db.data.users.find((u) => u.id === "test_u1")).toBeUndefined();
  });

  it("insert() makes a new row visible to the running app AND durable (upsert alone only persists)", async () => {
    const user = { id: "test_ins1", email: "ins@x.com", name: "Ins", role: "candidate", passwordHash: "" } as unknown as typeof db.data.users[number];
    await db.upsert("users", user);
    expect(db.data.users.find((u) => u.id === "test_ins1")).toBeUndefined(); // the trap insert() exists to avoid

    await db.insert("users", user);
    expect(db.data.users.filter((u) => u.id === "test_ins1")).toHaveLength(1); // visible now, not duplicated

    await db.insert("users", { ...user, name: "Ins renamed" }); // same id again: replaced, never doubled
    expect(db.data.users.filter((u) => u.id === "test_ins1")).toHaveLength(1);
    expect(db.data.users.find((u) => u.id === "test_ins1")?.name).toBe("Ins renamed");

    db.data.users = [];
    await db.read();
    expect(db.data.users.find((u) => u.id === "test_ins1")?.name).toBe("Ins renamed");
    await db.remove("users", "test_ins1");
  });
});

// Saving used to send one statement per row, and many admin clicks rewrote EVERY table (so a click could take many seconds against
// a database on another machine). These cover the batched writer and the targeted multi-row calls that replaced those rewrites.
describe("batched and targeted writes", () => {
  type Q = typeof db.data.questions[number];
  const mkQ = (id: string, examId: string, prompt = "p"): Q => ({ id, examId, type: "mcq", prompt, points: 1 } as unknown as Q);
  const reload = async () => { db.data.questions = []; await db.read(); };
  const mine = () => db.data.questions.filter((q) => q.examId === "batch-exam");
  const cleanUp = async () => { const ids = mine().map((q) => q.id); db.data.questions = db.data.questions.filter((q) => q.examId !== "batch-exam"); await db.removeMany("questions", ids); };

  it("write() saves every row, in order, across several statements, and the last of two rows with the same id wins", async () => {
    const rows = Array.from({ length: 450 }, (_, i) => mkQ(`bq${String(i).padStart(3, "0")}`, "batch-exam", `prompt ${i}`));
    rows.push(mkQ("bq007", "batch-exam", "prompt 7 (again)")); // a duplicate id must not crash the flush
    db.data.questions.push(...rows);
    await db.write();
    await reload();
    const got = mine();
    expect(got).toHaveLength(450);
    expect(got.map((q) => q.id)).toEqual(rows.slice(0, 450).map((q) => q.id)); // order kept
    expect(got.find((q) => q.id === "bq007")?.prompt).toBe("prompt 7 (again)");
    await cleanUp();
  }, 30000);

  it("writeTable() rewrites only that table, with the new order", async () => {
    db.data.questions.push(mkQ("o1", "batch-exam"), mkQ("o2", "batch-exam"), mkQ("o3", "batch-exam"));
    await db.writeTable("questions");
    db.data.questions = [...db.data.questions.filter((q) => q.examId !== "batch-exam"), ...["o3", "o1", "o2"].map((id) => db.data.questions.find((q) => q.id === id)!)];
    await db.writeTable("questions");
    await reload();
    expect(mine().map((q) => q.id)).toEqual(["o3", "o1", "o2"]);
    await cleanUp();
  });

  it("upsertMany() saves and overwrites many rows at once, and splits very large rows over several statements", async () => {
    const big = "x".repeat(2_500_000); // two of these are over the per-statement size limit
    await db.upsertMany("questions", [mkQ("m1", "batch-exam", big), mkQ("m2", "batch-exam", big), mkQ("m3", "batch-exam", "small")]);
    await db.upsertMany("questions", [mkQ("m3", "batch-exam", "small, edited")]);
    await reload();
    expect(mine().map((q) => q.id).sort()).toEqual(["m1", "m2", "m3"]);
    expect(mine().find((q) => q.id === "m3")?.prompt).toBe("small, edited");
    expect(mine().find((q) => q.id === "m1")?.prompt.length).toBe(2_500_000);
    await cleanUp();
  }, 30000);

  it("a transaction's upsertMany/removeMany all happen, or none do", async () => {
    await db.upsertMany("questions", [mkQ("t1", "batch-exam"), mkQ("t2", "batch-exam")]);
    await expect(db.transaction(async (tx) => {
      await tx.upsertMany("questions", [mkQ("t3", "batch-exam"), mkQ("t4", "batch-exam")]);
      await tx.removeMany("questions", ["t1"]);
      throw new Error("interrupted");
    })).rejects.toThrow("interrupted");
    await reload();
    expect(mine().map((q) => q.id).sort()).toEqual(["t1", "t2"]); // nothing from the failed transaction stuck

    await db.transaction(async (tx) => {
      await tx.upsertMany("questions", [mkQ("t3", "batch-exam")]);
      await tx.removeMany("questions", ["t1"]);
      await tx.removeMany("questions", []); // nothing to remove is fine
    });
    await reload();
    expect(mine().map((q) => q.id).sort()).toEqual(["t2", "t3"]);
    await cleanUp();
  });
});

describe("snapshotStore (off-mirror, indexed by attempt)", () => {
  const mk = (n: number, at: string) => ({ id: `s${n}`, attemptId: "att1", at, dataUrl: `frame${n}` });

  it("adds frames and lists them oldest-first", async () => {
    await snapshotStore.add(mk(1, "2026-01-01T00:00:01Z"));
    await snapshotStore.add(mk(2, "2026-01-01T00:00:02Z"));
    const list = await snapshotStore.forAttempt("att1");
    expect(list.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("returns the latest frame", async () => {
    expect((await snapshotStore.latest("att1"))?.id).toBe("s2");
  });

  it("trims to the most recent N", async () => {
    await snapshotStore.add(mk(3, "2026-01-01T00:00:03Z"));
    await snapshotStore.trim("att1", 2);
    const list = await snapshotStore.forAttempt("att1");
    expect(list.map((s) => s.id)).toEqual(["s2", "s3"]);
  });

  it("purges frames older than a cutoff", async () => {
    const removed = await snapshotStore.purgeOlderThan("2026-01-01T00:00:03Z");
    expect(removed).toBe(1); // s2 dropped, s3 kept
    expect((await snapshotStore.forAttempt("att1")).map((s) => s.id)).toEqual(["s3"]);
  });

  it("removes all frames for given attempts", async () => {
    await snapshotStore.removeForAttempts(["att1"]);
    expect(await snapshotStore.forAttempt("att1")).toEqual([]);
  });

  it("is never held in the in-memory mirror", () => {
    expect((db.data as Record<string, unknown>).snapshots).toBeUndefined();
  });
});

describe("auditStore & emailStore (off-mirror append-only logs)", () => {
  it("records audit entries and returns them newest-first", async () => {
    await auditStore.add({ id: "a1", at: "2026-02-01T00:00:01Z", actorId: "u", actorName: "U", action: "x", target: "t1" });
    await auditStore.add({ id: "a2", at: "2026-02-01T00:00:02Z", actorId: "u", actorName: "U", action: "x", target: "t2" });
    const recent = await auditStore.recent(10);
    expect(recent[0].id).toBe("a2"); // newest first
    expect(recent.map((l) => l.id)).toContain("a1");
  });

  it("respects the audit recent() limit", async () => {
    expect((await auditStore.recent(1)).length).toBe(1);
    expect(await auditStore.count()).toBeGreaterThanOrEqual(2);
  });

  it("logs emails newest-first by send time", async () => {
    await emailStore.add({ id: "e1", to: "a@x.com", subject: "s1", body: "b", sentAt: "2026-02-01T00:00:01Z", delivery: "logged", provider: "mock" } as Parameters<typeof emailStore.add>[0]);
    await emailStore.add({ id: "e2", to: "b@x.com", subject: "s2", body: "b", sentAt: "2026-02-01T00:00:02Z", delivery: "logged", provider: "mock" } as Parameters<typeof emailStore.add>[0]);
    const recent = await emailStore.recent(10);
    expect(recent[0].id).toBe("e2");
    expect(await emailStore.count()).toBeGreaterThanOrEqual(2);
  });

  it("keeps neither log in the in-memory mirror", () => {
    const mirror = db.data as Record<string, unknown>;
    expect(mirror.auditLogs).toBeUndefined();
    expect(mirror.emails).toBeUndefined();
  });
});

describe("proctorStore (off-mirror, batched by attempt)", () => {
  const ev = (id: string, attemptId: string, severity: string, at: string, type = "tab_switch") =>
    ({ id, attemptId, type, severity, message: "", at } as Parameters<typeof proctorStore.add>[0]);

  it("adds events and lists them per attempt oldest-first", async () => {
    await proctorStore.add(ev("p1", "ax1", "info", "2026-03-01T00:00:01Z"));
    await proctorStore.add(ev("p2", "ax1", "high", "2026-03-01T00:00:02Z"));
    await proctorStore.add(ev("p3", "ax2", "warning", "2026-03-01T00:00:03Z"));
    expect((await proctorStore.forAttempt("ax1")).map((e) => e.id)).toEqual(["p1", "p2"]);
  });

  it("batches many attempts in one query into a Map", async () => {
    const map = await proctorStore.forAttempts(["ax1", "ax2"]);
    expect(map.get("ax1")?.length).toBe(2);
    expect(map.get("ax2")?.length).toBe(1);
  });

  it("allFlagged excludes info-severity events", async () => {
    const flagged = await proctorStore.allFlagged();
    const ids = flagged.map((e) => e.id);
    expect(ids).toContain("p2");
    expect(ids).toContain("p3");
    expect(ids).not.toContain("p1");
  });

  it("removes events for given attempts", async () => {
    await proctorStore.removeForAttempts(["ax1", "ax2"]);
    expect(await proctorStore.forAttempt("ax1")).toEqual([]);
  });

  it("is not held in the in-memory mirror", () => {
    expect((db.data as Record<string, unknown>).proctorEvents).toBeUndefined();
  });
});

describe("answerStore (off-mirror, indexed by attempt)", () => {
  const mk = (id: string, attemptId: string, questionId: string, value: string) =>
    ({ id, attemptId, questionId, value, correct: null } as Parameters<typeof answerStore.upsert>[0]);

  it("rolls back every grading batch when a later submission write fails", async () => {
    const attemptId = "atomic-submission";
    const rows = Array.from({ length: 51 }, (_, i) => mk(`atomic-${i}`, attemptId, `q${i}`, "A"));
    await answerStore.upsert(rows[0]);
    const graded = rows.map((answer) => ({ ...answer, correct: true, awardedPoints: 1 }));
    await expect(db.transaction(async (tx) => {
      await tx.upsertAnswers(null, graded);
      throw new Error("submission interrupted");
    })).rejects.toThrow("submission interrupted");
    expect(await answerStore.forAttempt(attemptId)).toEqual([rows[0]]);

    graded[50].value = "";
    await db.transaction(async (tx) => {
      await tx.upsertAnswers(null, graded);
    });
    const stored = await answerStore.forAttempt(attemptId);
    expect(stored).toHaveLength(51);
    expect(stored.every((answer) => answer.awardedPoints === 1)).toBe(true);
    expect(await answerStore.answeredCounts([attemptId, "missing"])).toEqual(new Map([[attemptId, 50]]));
  });

  it("upserts and reads answers per attempt", async () => {
    await answerStore.upsert(mk("an1", "att9", "q1", "A"));
    await answerStore.upsert(mk("an2", "att9", "q2", "B"));
    expect((await answerStore.forAttempt("att9")).map((a) => a.id).sort()).toEqual(["an1", "an2"]);
  });

  it("updates an existing answer in place (same id)", async () => {
    await answerStore.upsert({ ...mk("an1", "att9", "q1", "CHANGED"), awardedPoints: 5 } as Parameters<typeof answerStore.upsert>[0]);
    const a = await answerStore.byId("an1");
    expect(a?.value).toBe("CHANGED");
    expect(a?.awardedPoints).toBe(5);
    expect((await answerStore.forAttempt("att9")).length).toBe(2); // not duplicated
  });

  it("finds a single answer by attempt + question", async () => {
    expect((await answerStore.forAttemptQuestion("att9", "q2"))?.id).toBe("an2");
  });

  it("stores one row when two first saves for the same question overlap", async () => {
    const [first, second] = await Promise.all([
      answerStore.prepareResponse("concurrent", "q1", "A"),
      answerStore.prepareResponse("concurrent", "q1", "B"),
    ]);
    await Promise.all([answerStore.upsert(first), answerStore.upsert(second)]);
    const answers = await answerStore.forAttempt("concurrent");
    expect(answers).toHaveLength(1);
    expect(await answerStore.prepareResponse("concurrent", "q1", "C")).toMatchObject({ id: answers[0].id, value: "C" });
    expect(await answerStore.prepareResponse("att9", "q2", "C")).toMatchObject({ id: "an2", value: "C" });
  });

  it("batches answers for many attempts", async () => {
    await answerStore.upsert(mk("an3", "att10", "q1", "C"));
    const map = await answerStore.forAttempts(["att9", "att10"]);
    expect(map.get("att9")?.length).toBe(2);
    expect(map.get("att10")?.length).toBe(1);
  });

  it("removes answers for given attempts", async () => {
    await answerStore.removeForAttempts(["att9", "att10"]);
    expect(await answerStore.forAttempt("att9")).toEqual([]);
  });

  it("is not held in the in-memory mirror", () => {
    expect((db.data as Record<string, unknown>).answers).toBeUndefined();
  });
});

describe("reliabilityStore (off-mirror raw samples, indexed by subsystem + time)", () => {
  const mk = (id: string, subsystem: string, at: string, status = "operational") =>
    ({ id, subsystem, at, status, requestCount: 10, errorCount: 0, avgLatencyMs: 100, minLatencyMs: 80, maxLatencyMs: 150, p95LatencyMs: 140, p99LatencyMs: 149 } as Parameters<typeof reliabilityStore.add>[0]);

  it("adds samples and reads them back within a time window, oldest-first", async () => {
    await reliabilityStore.add(mk("rs1", "database", "2026-05-01T00:00:00Z"));
    await reliabilityStore.add(mk("rs2", "database", "2026-05-01T00:01:00Z"));
    await reliabilityStore.add(mk("rs3", "examDelivery", "2026-05-01T00:02:00Z"));
    const dbOnly = await reliabilityStore.forWindow("database", "2026-05-01T00:00:00Z", "2026-05-01T23:59:59Z");
    expect(dbOnly.map((s) => s.id)).toEqual(["rs1", "rs2"]);
  });

  it("returns every subsystem when none is specified", async () => {
    const all = await reliabilityStore.forWindow(null, "2026-05-01T00:00:00Z", "2026-05-01T23:59:59Z");
    expect(all.map((s) => s.id).sort()).toEqual(["rs1", "rs2", "rs3"]);
  });

  it("excludes samples outside the window", async () => {
    const none = await reliabilityStore.forWindow("database", "2026-06-01T00:00:00Z", "2026-06-02T00:00:00Z");
    expect(none).toEqual([]);
  });

  it("purges samples older than a cutoff", async () => {
    const removed = await reliabilityStore.purgeOlderThan("2026-05-01T00:01:30Z");
    expect(removed).toBe(2); // rs1, rs2 dropped (rs3 kept — after cutoff)
    const remaining = await reliabilityStore.forWindow(null, "2026-05-01T00:00:00Z", "2026-05-01T23:59:59Z");
    expect(remaining.map((s) => s.id)).toEqual(["rs3"]);
  });

  it("is never held in the in-memory mirror", () => {
    expect((db.data as Record<string, unknown>).reliabilitySamples).toBeUndefined();
  });
});

describe("reliabilityRollupStore (off-mirror daily aggregates)", () => {
  const mk = (subsystem: string, date: string, uptimePct: number) =>
    ({ id: `${subsystem}:${date}`, subsystem, date, sampleCount: 1440, upSamples: 1440, degradedSamples: 0, downSamples: 0, uptimePct, avgLatencyMs: 100, minLatencyMs: 80, maxLatencyMs: 150, p95LatencyMs: 140, p99LatencyMs: 149, requestCount: 1000, errorCount: 0 } as Parameters<typeof reliabilityRollupStore.upsert>[0]);

  it("upserts a rollup and reads it back within a date window", async () => {
    await reliabilityRollupStore.upsert(mk("database", "2026-05-01", 100));
    await reliabilityRollupStore.upsert(mk("database", "2026-05-02", 99.9));
    const rows = await reliabilityRollupStore.forWindow("database", "2026-05-01", "2026-05-02");
    expect(rows.map((r) => r.date)).toEqual(["2026-05-01", "2026-05-02"]);
  });

  it("updates an existing rollup in place (same id) rather than duplicating", async () => {
    await reliabilityRollupStore.upsert(mk("database", "2026-05-01", 95));
    const rows = await reliabilityRollupStore.forWindow("database", "2026-05-01", "2026-05-01");
    expect(rows.length).toBe(1);
    expect(rows[0].uptimePct).toBe(95);
  });

  it("is never held in the in-memory mirror", () => {
    expect((db.data as Record<string, unknown>).reliabilityDailyRollups).toBeUndefined();
  });
});

describe("reliabilityIncidents (mirrored collection)", () => {
  it("is part of the in-memory mirror and survives a re-read", async () => {
    await db.upsert("reliabilityIncidents", {
      id: "inc1", subsystem: "database", severity: "major", status: "resolved",
      title: "Elevated database latency", openedAt: "2026-05-01T00:00:00Z", resolvedAt: "2026-05-01T00:05:00Z",
      autoResolved: true, timeline: [], impact: null,
    } as unknown as typeof db.data.reliabilityIncidents[number]);
    db.data.reliabilityIncidents = [];
    await db.read();
    expect(db.data.reliabilityIncidents.find((i) => i.id === "inc1")?.title).toBe("Elevated database latency");
  });
});

describe("dumpAll includes the new reliability tables", () => {
  it("includes reliability_samples, reliability_daily_rollups, and reliabilityIncidents in a full backup dump", async () => {
    const dump = await dumpAll();
    expect(Array.isArray(dump.reliability_samples)).toBe(true);
    expect(Array.isArray(dump.reliability_daily_rollups)).toBe(true);
    expect(Array.isArray(dump.reliabilityIncidents)).toBe(true);
    expect((dump.reliability_samples as { id: string }[]).some((s) => s.id === "rs3")).toBe(true);
    expect((dump.reliability_daily_rollups as { id: string }[]).some((r) => r.id === "database:2026-05-01")).toBe(true);
    expect((dump.reliabilityIncidents as { id: string }[]).some((i) => i.id === "inc1")).toBe(true);
  });
});
