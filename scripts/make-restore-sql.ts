// Turns one of the app's own backups into SQL that puts a school's deleted students and exams back (see server/restoreSql.ts for
// exactly what it brings back and why it is safe to run). It does not touch any database itself: it only writes .sql files, which
// you then run in phpPgAdmin on the live site.
//
// Usage:
//   npx tsx scripts/make-restore-sql.ts <backup.json.gz> [<another-backup.json.gz> …] --tenant <schoolId> [--out restore-sql] [--newer]
//
// Add --newer when you already restored an OLDER backup and this one is more recent: it then updates the rows that came back
// from the older one (student accounts excepted) instead of leaving them as they were.
//
// You can give more than one backup (for example the newest one from before the delete, and an older one): they are combined,
// and a row that is in both is only inserted once. The files are written to the --out folder (default: restore-sql, which is
// ignored by git because it holds student data).
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { buildRestoreSql, restoreCheckSql } from "../server/restoreSql.ts";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const tenant = flag("--tenant");
const outDir = flag("--out") ?? "restore-sql";
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--tenant" && args[i - 1] !== "--out");

if (!tenant || files.length === 0) {
  console.error("Usage: npx tsx scripts/make-restore-sql.ts <backup.json.gz> [more backups…] --tenant <schoolId> [--out restore-sql]");
  process.exit(1);
}

// Combine the backups: tables are merged by id, the first backup given wins when a row is in more than one.
const merged: Record<string, any[]> = {};
const seen: Record<string, Set<string>> = {};
let takenAt = "";
for (const f of files) {
  const parsed = JSON.parse(gunzipSync(fs.readFileSync(f)).toString("utf8")) as { takenAt: string; data: Record<string, any[]> };
  console.log(`${path.basename(f)}: taken ${parsed.takenAt}`);
  takenAt = takenAt || parsed.takenAt;
  for (const [key, rows] of Object.entries(parsed.data)) {
    if (!Array.isArray(rows)) continue;
    merged[key] ??= []; seen[key] ??= new Set();
    for (const r of rows) {
      const id = r && typeof r === "object" ? String((r as { id?: unknown }).id ?? "") : "";
      if (id && seen[key].has(id)) continue;
      if (id) seen[key].add(id);
      merged[key].push(r);
    }
  }
}

// --newer: this backup is more recent than the one already restored, so it brings those rows up to date (see server/restoreSql.ts).
const result = buildRestoreSql(merged, { tenantId: tenant, takenAt, newer: args.includes("--newer") });
if (result.files.length === 0) {
  console.error(`\nNothing found for school ${tenant} in ${files.length === 1 ? "that backup" : "those backups"}. Check the school id, or try an older backup.`);
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });
for (const f of result.files) fs.writeFileSync(path.join(outDir, f.name), f.sql, "utf8");
fs.writeFileSync(path.join(outDir, "restore-check.sql"), restoreCheckSql(tenant), "utf8");

console.log(`\nFound in the backup${files.length > 1 ? "s" : ""} for school ${tenant}:`);
for (const [label, n] of Object.entries(result.counts)) console.log(`  ${label.padEnd(20)} ${n}`);
console.log(`\nWrote ${result.files.length} file${result.files.length === 1 ? "" : "s"} to ${path.resolve(outDir)}:`);
for (const f of result.files) console.log(`  ${f.name}  (${f.rows} rows, ${(f.sql.length / 1024).toFixed(0)} KB)`);
console.log("  restore-check.sql  (counts, to see what the school has before and after)");
console.log("\nRun restore-check.sql, then restore-01.sql, restore-02.sql … in order in phpPgAdmin (SQL tab, with 'Paginate results' unticked), then restore-check.sql again.");
console.log("Last, in cPanel: Stop App, wait about 30 seconds, Start App. The app reads its data at startup.");
