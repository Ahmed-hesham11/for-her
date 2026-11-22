// READ-ONLY export of the 21 public tables from Supabase to JSON-lines, from ONE consistent snapshot, in small retryable chunks.
//
// Why: the original export-supabase.sh streams each whole table in one connection. On a slow or unstable link (rehearsal: ~12 KB/s,
// connection dropped after ~140 s) that can never finish. Here a holder session opens a REPEATABLE READ READ ONLY transaction and
// publishes its snapshot (pg_export_snapshot); every chunk worker attaches to that exact snapshot (SET TRANSACTION SNAPSHOT), so all
// chunks of all 21 tables describe the SAME instant even though they are fetched minutes apart, and a failed chunk is simply retried
// (then split in half). If the holder dies the snapshot is gone and the WHOLE export fails; nothing is ever published partially.
//
// Output contract = export-supabase.sh: <table>.jsonl x21 + manifest.json (built by validate-export.mjs, written last, SHA-256 per file),
// the target directory must be empty, the files are published only after every table validated. Extra file: snapshot-info.json
// (snapshot time, chunk statistics, and an informational "drift since snapshot" recount taken from a fresh, non-snapshot session).
// Usage: node scripts/migration/export-supabase-snapshot.mjs <out_dir> [--concurrency=3] [--env-file=.env.migration]
// Test hook: EXPORT_TEST_FAIL_FIRST_ATTEMPTS=<n> makes the first n chunk attempts fail (proves retry); EXPORT_TEST_KILL_HOLDER_AFTER=<n chunks>
// kills the holder after n chunks (proves the whole export aborts without publishing).
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TABLES } from "./export-manifest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const OUT_ARG = argv.find((a) => !a.startsWith("--"));
const opt = (n, d) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const CONCURRENCY = Number(opt("concurrency", "3"));
// --consistency=snapshot (default): one exported REPEATABLE READ snapshot, held open by a holder session (needs a connection that survives the export).
// --consistency=verified: no long-lived connection (robust on an unstable link). A server-side content fingerprint of every table (row count +
//   MD5 over every row) is taken BEFORE and AFTER the chunked fetch; any write in between changes it and the export FAILS, so a successful run
//   proves the 21 files describe one static state. Use it under the write freeze (where it is equivalent to a snapshot). `sessions` is excluded
//   from the check (excluded by migration policy; the live site rewrites it on every request) and is exported best-effort and de-duplicated.
const MODE = opt("consistency", "snapshot");
if (!["snapshot", "verified"].includes(MODE)) { console.error("EXPORT FAILED: --consistency must be snapshot or verified"); process.exit(2); }
const ENV_FILE = path.resolve(opt("env-file", path.join(HERE, "..", "..", ".env.migration")));
const DOCKER = process.env.DOCKER_BIN || "docker";
const fail = (m) => { console.error("EXPORT FAILED: " + m); cleanup(); process.exit(1); };
if (!OUT_ARG) { console.error("usage: node export-supabase-snapshot.mjs <out_dir>"); process.exit(2); }
if (!fs.existsSync(ENV_FILE) || !fs.statSync(ENV_FILE).size) { console.error("EXPORT FAILED: credential environment file is missing or empty"); process.exit(2); }
for (const k of ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"]) if (!new RegExp(`^\\s*${k}=\\S+\\s*$`, "m").test(fs.readFileSync(ENV_FILE, "utf8"))) { console.error(`EXPORT FAILED: ${k} missing in the credential file`); process.exit(2); }
fs.mkdirSync(OUT_ARG, { recursive: true });
const OUT = fs.realpathSync(OUT_ARG);
if (fs.readdirSync(OUT).length) { console.error("EXPORT FAILED: output directory is not empty; use a new empty directory so exports can never be mixed"); process.exit(2); }
const TMP = fs.mkdtempSync(path.join(OUT, ".export-incomplete."));
const HOLDER = `forher-export-holder-${process.pid}-${Date.now()}`;
let holder = null, finished = false, keepalive = null;
function cleanup() {
  try { clearInterval(keepalive); } catch { /* none */ }
  try { spawnSync(DOCKER, ["rm", "-f", HOLDER], { stdio: "ignore" }); const ids = spawnSync(DOCKER, ["ps", "-aq", "--filter", `name=forher-export-w-${process.pid}-`], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean); if (ids.length) spawnSync(DOCKER, ["rm", "-f", ...ids], { stdio: "ignore" }); } catch { /* none */ }
  if (!finished) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* none */ } }
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { console.error(`EXPORT FAILED: interrupted (${s})`); cleanup(); process.exit(130); });

let runSeq = 0;
function runPsql(extraMounts, psqlTail, timeoutMs) {
  return new Promise((resolve) => {
    const name = `forher-export-w-${process.pid}-${++runSeq}`;
    const args = ["run", "--rm", "--name", name, "--env-file", ENV_FILE, ...extraMounts, "postgres:17", "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...psqlTail];
    const p = spawn(DOCKER, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    let out = "", err = "", timedOut = false; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => { timedOut = true; spawnSync(DOCKER, ["rm", "-f", name], { stdio: "ignore" }); p.kill("SIGKILL"); }, timeoutMs);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code: timedOut ? 124 : code, out, err: timedOut ? "timed out after " + timeoutMs + " ms" : err }); });
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. holder session: opens the snapshot and keeps it alive ----
// The Supabase role has statement_timeout = 2 min (found by the rehearsal: that, not the network, killed the original export's long
// streams). So the holder must NOT run one long statement: it idles inside the open transaction (idle_in_transaction timeout is 0)
// and receives a trivial `select 1` keepalive every 20 s through its stdin.
const startedUtc = new Date().toISOString();
let holderExit = null, holderErr = "", snap = null;
const NL = String.fromCharCode(10), BS = String.fromCharCode(92);
const firstLine = (t) => String(t).split(NL)[0];
if (MODE === "snapshot") {
holder = spawn(DOCKER, ["run", "--rm", "-i", "--name", HOLDER, "--env-file", ENV_FILE, "-v", `${TMP}:/out`, "postgres:17", "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
holder.stderr.on("data", (d) => (holderErr += d));
holder.on("close", (c) => { holderExit = c; });
holder.stdin.on("error", () => { /* holder already gone: detected via holderExit */ });
holder.stdin.write(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;", BS + "o /out/snapshot.id", "select pg_export_snapshot();", BS + "o", ""].join(NL));
keepalive = setInterval(() => { if (holderExit === null) holder.stdin.write("select 1;" + String.fromCharCode(10)); }, 20000);
for (let i = 0; i < 120 && snap === null; i++) { await wait(1000); if (holderExit !== null) fail("the snapshot holder session ended before publishing a snapshot: " + firstLine(holderErr).slice(0, 160)); try { const s = fs.readFileSync(path.join(TMP, "snapshot.id"), "utf8").trim(); if (/^[0-9A-F-]+$/i.test(s)) snap = s; } catch { /* not yet */ } }
if (!snap) fail("no snapshot id after 120 s");
console.log(`snapshot exported (id ${snap.slice(0, 4)}…) at ${startedUtc}; fetching in chunks, concurrency ${CONCURRENCY}`);
} else console.log(`verified mode (no snapshot holder) started ${startedUtc}; fetching in chunks, concurrency ${CONCURRENCY}`);
const holderAlive = () => MODE === "verified" || holderExit === null;
const holderWhy = () => (firstLine(holderErr) || "no error text").slice(0, 160);

// ---- 2. counts inside the snapshot ----
// verified mode: count + MD5 fingerprint of every row (order-independent), computed on the server; only ~21 short lines travel.
const FP = (t) => `select '${t}' as t, count(*) as n, md5(coalesce(string_agg(md5(to_jsonb(x)::text), '' order by md5(to_jsonb(x)::text)), '')) as h from public."${t}" x;`;
const CNT = (t) => `select '${t}' as t, count(*) as n, '-' as h from public."${t}";`;
const countSql = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; " + (MODE === "snapshot" ? "SET TRANSACTION SNAPSHOT '" + snap + "'; " : "") + TABLES.map(MODE === "snapshot" ? CNT : FP).join(" ") + " ROLLBACK;";
const parseFp = (out) => { const r = {}; for (const l of out.split(/\r?\n/)) { const m = /^([a-z_]+)\|(\d+)\|([0-9a-f-]+)$/.exec(l.trim()); if (m) r[m[1]] = { n: Number(m[2]), h: m[3] }; } return r; };
const MOUNT_SQL = ["-v", `${HERE}:/sql:ro`];
async function withRetry(label, fn) { let lastErr = ""; for (let a = 1; a <= 6; a++) { if (!holderAlive()) fail("the snapshot holder session died during the export (" + holderWhy() + "); the snapshot is gone (restart the whole export)"); const r = await fn(a); if (r.ok) return r; lastErr = r.err; console.log(`  retry ${label} (attempt ${a}): ${String(r.err).split("\n")[0].slice(0, 120)}`); await wait(Math.min(2000 * a, 8000)); } return { ok: false, err: lastErr }; }
const counts = {};
{
  const r = await withRetry("counts", async () => { const x = await runPsql([], ["-F", "|", "-c", countSql], 170000); return x.code === 0 ? { ok: true, out: x.out } : { ok: false, err: x.err }; });
  if (!r.ok) fail("could not read the snapshot row counts: " + r.err.split("\n")[0]);
  var fp1 = parseFp(r.out);
  for (const t of TABLES) { if (!(t in fp1)) fail("missing count/fingerprint for " + t); counts[t] = fp1[t].n; }
}
console.log("snapshot counts: " + TABLES.map((t) => `${t}=${counts[t]}`).join(" "));

// ---- 3. chunk workers ----
const CHUNK = { admin_audit_log: 500, products: 200, product_colors: 400, supplier_products: 600, orders: 300, meta_event_outbox: 400, sessions: 500, carts: 800, cart_items: 800, profiles: 600 };
const stats = { chunks: 0, attempts: 0, retries: 0, splits: 0, bytes: 0 };
let failBudget = Number(process.env.EXPORT_TEST_FAIL_FIRST_ATTEMPTS || 0); const killAfter = process.env.EXPORT_TEST_KILL_HOLDER_AFTER ? Number(process.env.EXPORT_TEST_KILL_HOLDER_AFTER) : null;
let partSeq = 0; const parts = {}; for (const t of TABLES) parts[t] = [];
async function fetchRange(t, off, lim, slot) {
  const file = `${t}.${String(off).padStart(8, "0")}.part`;
  const r = await withRetry(`${t}[${off}+${lim}]`, async () => {
    stats.attempts++;
    if (failBudget > 0) { failBudget--; return { ok: false, err: "simulated chunk failure (test hook)" }; }
    try { fs.rmSync(path.join(TMP, file), { force: true }); } catch { /* none */ }
    const x = await runPsql([...MOUNT_SQL, "-v", `${TMP}:/out`], ["-v", `t=${t}`, ...(snap ? ["-v", `snap=${snap}`] : []), "-v", `off=${off}`, "-v", `lim=${lim}`, "-v", `outfile=/out/${file}`, "-f", "/sql/export-chunk.sql"], 180000);
    if (x.code !== 0 || !fs.existsSync(path.join(TMP, file))) return { ok: false, err: x.err || "no output file" };
    const text = fs.readFileSync(path.join(TMP, file), "utf8"); const n = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
    const expect = Math.min(lim, Math.max(0, counts[t] - off));
    if (n !== expect && !(MODE === "verified" && t === "sessions")) return { ok: false, err: `chunk has ${n} rows, expected ${expect}` };
    return { ok: true, n, bytes: Buffer.byteLength(text) };
  });
  if (r.ok) { stats.chunks++; stats.bytes += r.bytes; parts[t].push({ off, file }); if (killAfter !== null && stats.chunks === killAfter) spawnSync(DOCKER, ["kill", HOLDER], { stdio: "ignore" }); return; }
  if (lim > 25) { stats.splits++; const h = Math.ceil(lim / 2); console.log(`  splitting ${t}[${off}+${lim}] into two chunks`); await fetchRange(t, off, h, slot); await fetchRange(t, off + h, lim - h, slot); return; }
  fail(`table ${t} chunk at offset ${off} could not be exported after retries`);
}
const tasks = []; for (const t of TABLES) { const size = CHUNK[t] ?? 1000; for (let off = 0; off < counts[t]; off += size) tasks.push({ t, off, lim: Math.min(size, counts[t] - off) }); }
let next = 0; let done = 0; const total = tasks.length;
async function worker(id) { while (next < tasks.length) { const k = tasks[next++]; await fetchRange(k.t, k.off, k.lim, id); done++; if (done % 10 === 0 || done === total) console.log(`  ${done}/${total} chunks, ${(stats.bytes / 1e6).toFixed(1)} MB, ${stats.attempts - stats.chunks} failed attempts`); } }
await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
clearInterval(keepalive);
if (!holderAlive()) fail("the snapshot holder died; export aborted: " + holderWhy());
// verified mode: fingerprint again; anything but sessions that differs means someone wrote during the export.
let fp2 = null; const fpChanged = [];
if (MODE === "verified") {
  const r2 = await withRetry("fingerprint-after", async () => { const x = await runPsql([], ["-F", "|", "-c", countSql], 170000); return x.code === 0 ? { ok: true, out: x.out } : { ok: false, err: x.err }; });
  if (!r2.ok) fail("could not take the closing fingerprint: " + firstLine(r2.err));
  fp2 = parseFp(r2.out);
  for (const t of TABLES) if (!fp2[t] || fp2[t].n !== fp1[t].n || fp2[t].h !== fp1[t].h) fpChanged.push(t);
  const blocking = fpChanged.filter((t) => t !== "sessions");
  if (blocking.length) fail("data changed during the export (writes were not frozen / quiet window missed): " + blocking.join(", ") + ". Nothing published; run again.");
  console.log("closing fingerprint equals the opening one for all tables except excluded sessions" + (fpChanged.includes("sessions") ? " (sessions changed, best-effort)" : ""));
}

// ---- 4. assemble, validate, publish ----
for (const t of TABLES) {
  const ordered = parts[t].sort((a, b) => a.off - b.off); const fd = fs.openSync(path.join(TMP, `${t}.jsonl`), "w");
  for (const p of ordered) { fs.writeSync(fd, fs.readFileSync(path.join(TMP, p.file))); fs.rmSync(path.join(TMP, p.file)); }
  fs.closeSync(fd);
  if (MODE === "verified" && t === "sessions") { // best-effort table (excluded by policy): de-duplicate by id, count what was really written
    const seen = new Set(); const kept = []; for (const l of fs.readFileSync(path.join(TMP, `${t}.jsonl`), "utf8").split(NL)) { if (!l.trim()) continue; const k = JSON.parse(l).id; if (!seen.has(k)) { seen.add(k); kept.push(l); } }
    fs.writeFileSync(path.join(TMP, `${t}.jsonl`), kept.length ? kept.join(NL) + NL : ""); counts[t] = kept.length;
  }
  fs.writeFileSync(path.join(TMP, `${t}.count`), String(counts[t]) + "\n");
}
fs.writeFileSync(path.join(TMP, "recount.txt"), TABLES.map((t) => `${t}|${counts[t]}`).join("\n") + "\n");
const v = spawnSync(process.execPath, [path.join(HERE, "validate-export.mjs"), "--input", TMP, "--manifest", path.join(TMP, "manifest.json"), "--started", startedUtc, "--recount", path.join(TMP, "recount.txt")], { encoding: "utf8" });
if (v.status !== 0) fail((v.stderr || v.stdout || "validator failed").trim());
// informational drift: fresh NON-snapshot recount (what customers wrote since the snapshot)
const live = await runPsql([], ["-F", "|", "-c", "BEGIN READ ONLY; " + TABLES.map((t) => `select '${t}' as t, count(*) as n from public."${t}";`).join(" ") + " ROLLBACK;"], 120000);
const drift = {}; if (live.code === 0) for (const l of live.out.split(/\r?\n/)) { const m = /^([a-z_]+)\|(\d+)$/.exec(l.trim()); if (m && Number(m[2]) !== counts[m[1]]) drift[m[1]] = { snapshot: counts[m[1]], now: Number(m[2]) }; }
fs.writeFileSync(path.join(TMP, "snapshot-info.json"), JSON.stringify({ tool: "export-supabase-snapshot.mjs", consistency: MODE, snapshotStartedUtc: startedUtc, snapshotCounts: counts, fingerprintsBefore: MODE === "verified" ? fp1 : undefined, fingerprintsAfter: MODE === "verified" ? fp2 : undefined, fingerprintChangedTables: MODE === "verified" ? fpChanged : undefined, sessionsNote: MODE === "verified" ? "best-effort, excluded from consistency by migration policy" : undefined, stats, driftSinceSnapshot: live.code === 0 ? drift : "unavailable", finishedUtc: new Date().toISOString() }, null, 2));
for (const t of TABLES) fs.renameSync(path.join(TMP, `${t}.jsonl`), path.join(OUT, `${t}.jsonl`));
fs.renameSync(path.join(TMP, "snapshot-info.json"), path.join(OUT, "snapshot-info.json"));
fs.renameSync(path.join(TMP, "manifest.json"), path.join(OUT, "manifest.json"));
const ver = spawnSync(process.execPath, [path.join(HERE, "validate-export.mjs"), "--verify", OUT], { encoding: "utf8" });
if (ver.status !== 0) { try { fs.rmSync(path.join(OUT, "manifest.json")); } catch { /* none */ } fail("the published files did not verify against the manifest"); }
finished = true; clearInterval(keepalive); try { holder.stdin.end("ROLLBACK;" + NL + BS + "q" + NL); } catch { /* none */ } spawnSync(DOCKER, ["rm", "-f", HOLDER], { stdio: "ignore" }); fs.rmSync(TMP, { recursive: true, force: true });
console.log(`EXPORT COMPLETE (${MODE === "snapshot" ? "one snapshot" : "fingerprint-verified static state"}): tables=${TABLES.length} rows=${TABLES.reduce((a, t) => a + counts[t], 0)} chunks=${stats.chunks} retries=${stats.attempts - stats.chunks} splits=${stats.splits} bytes=${stats.bytes} drift=${JSON.stringify(drift)} manifest=${path.join(OUT, "manifest.json")}`);
process.exit(0);
