import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildManifest, TABLES, verifyExportDir } from "../scripts/migration/export-manifest.mjs";

// Offline tests of the export manifest and of the import tool's refusal to accept an unverified export. No database, no network.
const row = '{"id":"1","name":"عربية 😀 ","amount":"123.45"}';

function makeExport(counts: Record<string, number> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "forher-export-"));
  for (const t of TABLES) {
    const n = counts[t] ?? 2;
    writeFileSync(path.join(dir, `${t}.jsonl`), Array.from({ length: n }, () => row).join("\n") + (n ? "\n" : ""));
    writeFileSync(path.join(dir, `${t}.count`), `${n}\n`);
  }
  return dir;
}
async function publish(dir: string) {
  const r = await buildManifest(dir, { startedUtc: "2026-11-21T00:00:00Z" });
  assert.ok(r.manifest, JSON.stringify(r.failures));
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(r.manifest));
  return r.manifest;
}

test("the 21-table list is identical in export-supabase.sh, the manifest module and the import tool", () => {
  const sh = readFileSync("scripts/migration/export-supabase.sh", "utf8").match(/^TABLES=\(([^)]*)\)/m)?.[1].trim().split(/\s+/) ?? [];
  const imp = readFileSync("scripts/deployment/import-production.mjs", "utf8").match(/const ORDER = \[([^\]]*)\]/s)?.[1].match(/"([a-z_]+)"/g)?.map((s) => s.replace(/"/g, "")) ?? [];
  assert.equal(TABLES.length, 21);
  assert.deepEqual([...sh].sort(), [...TABLES].sort(), "export-supabase.sh");
  assert.deepEqual([...imp].sort(), [...TABLES].sort(), "import-production.mjs ORDER");
});

test("a complete export gets a manifest with names, sizes, row counts, SHA-256 and times, and verifies", async () => {
  const dir = makeExport({ purchases: 0, purchase_items: 0 });
  try {
    const m = await publish(dir);
    assert.equal(m.status, "complete");
    assert.equal(m.tableCount, 21);
    assert.equal(m.totalRows, 19 * 2);
    const orders = m.tables.find((t: { table: string }) => t.table === "orders")!;
    assert.equal(orders.rowCount, 2);
    assert.equal(orders.sourceRowCount, 2);
    assert.match(orders.sha256, /^[0-9a-f]{64}$/);
    assert.ok(orders.sizeBytes > 0 && orders.modifiedUtc && m.exportStartedUtc && m.exportFinishedUtc);
    assert.deepEqual(await verifyExportDir(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("incomplete or inconsistent exports are rejected", async () => {
  const cases: [string, (d: string) => void, RegExp][] = [
    ["a file missing", (d) => rmSync(path.join(d, "orders.jsonl")), /missing orders\.jsonl/],
    ["malformed JSONL", (d) => writeFileSync(path.join(d, "orders.jsonl"), "{not-json}\n"), /malformed JSONL orders\.jsonl line 1/],
    ["lines that are not objects", (d) => writeFileSync(path.join(d, "orders.jsonl"), "123\n"), /not a JSON object/],
    ["fewer rows than the source snapshot (truncated at a line boundary)", (d) => writeFileSync(path.join(d, "orders.jsonl"), row + "\n"), /incomplete file/],
    ["a missing source count", (d) => rmSync(path.join(d, "orders.count")), /missing source row count for orders/],
  ];
  for (const [name, mutate, expected] of cases) {
    const dir = makeExport();
    try {
      mutate(dir);
      const r = await buildManifest(dir);
      assert.ok(r.failures && !r.manifest, `${name}: must not produce a manifest`);
      assert.match(r.failures.join("; "), expected, name);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a table that changed while the export ran (writes not frozen) is rejected", async () => {
  const dir = makeExport();
  try {
    const recount = path.join(dir, "recount.txt");
    writeFileSync(recount, TABLES.map((t) => `${t}|${t === "orders" ? 3 : 2}`).join("\n") + "\n");
    const r = await buildManifest(dir, { recountFile: recount });
    assert.match((r.failures ?? []).join("; "), /orders changed during the export \(2 -> 3 rows\)/);
    writeFileSync(recount, TABLES.map((t) => `${t}|2`).join("\n") + "\n");
    assert.ok((await buildManifest(dir, { recountFile: recount })).manifest, "unchanged counts pass");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a published export cannot be edited, truncated, extended or have files removed without detection", async () => {
  const mutations: [string, (d: string) => void, RegExp][] = [
    ["edited byte", (d) => writeFileSync(path.join(d, "orders.jsonl"), readFileSync(path.join(d, "orders.jsonl"), "utf8").replace("123.45", "123.46")), /SHA-256 differs/],
    ["truncated", (d) => writeFileSync(path.join(d, "orders.jsonl"), row + "\n"), /size .* differs|has 1 rows/],
    ["row appended", (d) => writeFileSync(path.join(d, "orders.jsonl"), readFileSync(path.join(d, "orders.jsonl"), "utf8") + row + "\n"), /size .* differs|has 3 rows/],
    ["file removed", (d) => rmSync(path.join(d, "products.jsonl")), /missing products\.jsonl/],
    ["manifest removed", (d) => rmSync(path.join(d, "manifest.json")), /manifest\.json is missing/],
    ["manifest marked partial", (d) => { const m = JSON.parse(readFileSync(path.join(d, "manifest.json"), "utf8")); m.status = "partial"; writeFileSync(path.join(d, "manifest.json"), JSON.stringify(m)); }, /status is "partial"/],
  ];
  for (const [name, mutate, expected] of mutations) {
    const dir = makeExport();
    try {
      await publish(dir);
      assert.deepEqual(await verifyExportDir(dir), [], "starts valid");
      mutate(dir);
      assert.match((await verifyExportDir(dir)).join("; "), expected, name);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("import-production refuses an export without a valid manifest before it connects to any database", () => {
  const dir = makeExport();
  const log = path.join(dir, "import.log");
  const run = () => spawnSync(process.execPath, ["scripts/deployment/import-production.mjs", `--export-dir=${dir}`, "--expect-host=127.0.0.1", "--expect-db=forher_none", "--expect-user=nobody", `--log=${log}`],
    { env: { ...process.env, PROD_IMPORT_URL: "mysql://nobody:x@127.0.0.1:1/forher_none" }, encoding: "utf8" });
  try {
    const r = run(); // 21 files exist, but there is no manifest.json
    assert.equal(r.status, 2);
    assert.match(r.stdout + r.stderr + readFileSync(log, "utf8"), /export manifest check failed: manifest\.json is missing/);
    mkdirSync(path.join(dir, "x"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the failure-mode script (mock Docker) passes: failed Docker/psql, missing output, malformed JSONL, truncation, writes during export, interruption", { timeout: 240_000 }, (t) => {
  const bash = spawnSync("bash", ["--version"], { encoding: "utf8" });
  if (bash.status !== 0) return t.skip("bash not available");
  const r = spawnSync("bash", ["scripts/migration/test-export-reliability.sh"], { encoding: "utf8", timeout: 230_000 });
  assert.equal(r.status, 0, (r.stdout + r.stderr).split("\n").filter((l) => /FAIL|RESULT/.test(l)).join("\n"));
  assert.match(r.stdout, /RESULT pass=\d+ fail=0/);
});
