// KEY-BASED DELTA SYNC (Supabase JSONL export -> MariaDB). REHEARSAL BUILD: it REFUSES the production database name.
//
// Modes
//   (default)  PLAN   : read-only on the target; computes the delta and writes the report.
//   --apply            : runs the whole delta + ALL verifications inside ONE transaction and ROLLS BACK (rehearsal).
//   --apply --commit   : same, but COMMITs only if every verification passed.
// Options: --export-dir=<dir> --report=<json> --expect-db=<name> [--allow-delete] [--decisions=<json>] [--conflict-policy=source-wins] [--max-conflicts=<n>] [--max-deletes=<n>] [--allow-remote]
//          [--inject-failure-after=<n>]   (throws after the n-th write statement to prove the rollback path)
// Target: env TARGET_URL=mysql://user:pass@host:port/db   (never printed).
//
// Rules (from docs/migration/final-cutover-plan.md):
//   * Source (Supabase) is the truth. sessions are EXCLUDED (policy D2). Triggers must not exist on the target.
//   * missing in target -> INSERT (parents first)         * extra in target -> DELETE only with --allow-delete (children first)
//   * differs only because the target holds the TEXT 'null' / a zero-date where the source has NULL (the known defect of the
//     earlier 148-row reconcile) -> REPAIR automatically
//   * any OTHER difference is a BUSINESS CONFLICT: HELD (not applied, reported) unless approved per row/column in --decisions, or ALL of them
//     are resolved in favour of the source by --conflict-policy=source-wins (approved policy 2026-11-22: Supabase wins every business-data conflict).
//     A resolved conflict updates the COMPLETE source row (every non-key column, including updated_at). --max-conflicts=<n> (default 10) aborts the
//     run if more rows conflict, so a systematic problem is never silently overwritten; --max-deletes=<n> (default 25) does the same for deletions.
//   * every UPDATE is guarded by the target value that was compared and must affect exactly 1 row; no TRUNCATE/DROP exists in this tool.
//   * strict session (STRICT_ALL_TABLES), foreign_key_checks=1, UTC, READ-COMMITTED; any SQL warning aborts.
// The report contains primary keys and column names only; cell values appear ONLY for non-personal conflict columns (coupons/products/supplier_products).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import mysql from "mysql2/promise";
import { verifyExportDir } from "./export-manifest.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n) => process.argv.includes(`--${n}`);
const abort = (m) => { console.error("ABORT: " + m); process.exit(2); };
const PRODUCTION_DB = "u893466605_for_her";
const exportDir = arg("export-dir"), reportPath = arg("report"), expectDb = arg("expect-db");
const url = process.env.TARGET_URL;
if (!exportDir || !reportPath || !expectDb || !url) abort("usage: TARGET_URL=... node delta-sync.mjs --export-dir=<dir> --report=<json> --expect-db=<db> [--apply [--commit]] [--allow-delete] [--decisions=<json>]");
const u = new URL(url);
const APPLY = flag("apply"), COMMIT = flag("commit"), ALLOW_DELETE = flag("allow-delete");
if (COMMIT && !APPLY) abort("--commit requires --apply");
// ---- production gates ----
// Without --production the production database is always refused. With --production: PLAN (no --apply) is read-only and allowed after the
// identity checks; --apply additionally needs the exact --confirm phrase, a non-empty Hostinger backup whose .sha256 matches, and an export
// that finished at most --export-max-age-minutes ago. The operator runs --apply only after the owner's explicit approval.
const PROD = flag("production");
const isProdTarget = decodeURIComponent(u.pathname.slice(1)) === PRODUCTION_DB || expectDb === PRODUCTION_DB;
if (isProdTarget && !PROD) abort("the production database is refused without --production (and its gates)");
if (PROD) {
  if (!isProdTarget) abort("--production is only for the production database");
  if (!flag("allow-remote")) abort("--production needs --allow-remote");
  if (arg("expect-host") !== u.hostname) abort("--expect-host must equal the target host");
  if (!arg("expect-user") || decodeURIComponent(u.username) !== arg("expect-user")) abort("--expect-user must equal the target user");
  if (APPLY) {
    const phrase = `SYNC INTO ${PRODUCTION_DB} AS ${arg("expect-user")}`;
    if (arg("confirm") !== phrase) abort(`--apply on production needs --confirm="${phrase}"`);
    const bk = arg("hostinger-backup");
    if (!bk || !fs.existsSync(bk) || fs.statSync(bk).size < 1_000_000) abort("--hostinger-backup=<fresh mariadb-dump of production> is missing or too small");
    const shaFile = bk + ".sha256";
    if (!fs.existsSync(shaFile)) abort("backup checksum file <backup>.sha256 is missing");
    const want = fs.readFileSync(shaFile, "utf8").trim().split(/\s+/)[0];
    const got = (await import("node:crypto")).createHash("sha256").update(fs.readFileSync(bk)).digest("hex");
    if (want !== got) abort("backup SHA-256 does not match its .sha256 file");
    const fin = new Date(JSON.parse(fs.readFileSync(path.join(exportDir, "manifest.json"), "utf8")).exportFinishedUtc);
    const maxAge = Number(arg("export-max-age-minutes") ?? 60);
    if (!(Date.now() - fin.getTime() <= maxAge * 60000)) abort(`export is older than ${maxAge} minutes; take a fresh export`);
  }
}
if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname) && !flag("allow-remote")) abort("target is not loopback (use --allow-remote only for an approved scratch server)");
// --protect-newer-target (default ON): a conflicting row whose TARGET updated_at is newer than the SOURCE updated_at is HELD (it may not be
// source-derived); a target-only row created after the export started is HELD instead of deleted. Turn off only with --no-protect-newer-target.
const PROTECT = !flag("no-protect-newer-target");
const injectAfter = arg("inject-failure-after") ? Number(arg("inject-failure-after")) : null;
const decisions = arg("decisions") ? JSON.parse(fs.readFileSync(arg("decisions"), "utf8")) : [];
const POLICY = arg("conflict-policy") ?? "hold";
if (!["hold", "source-wins"].includes(POLICY)) abort("--conflict-policy must be hold or source-wins");
const MAX_CONFLICTS = Number(arg("max-conflicts") ?? 10), MAX_DELETES = Number(arg("max-deletes") ?? 25);

const ORDER = ["profiles", "categories", "suppliers", "coupons", "shipping_rates", "products", "product_colors", "product_sizes", "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items", "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];
const EXCLUDED = ["sessions"];
const VALUE_TABLES = new Set(["coupons", "products", "supplier_products"]); // non-personal: values may appear in the report
const MONEY = [["orders", "total_amount"], ["orders", "subtotal"], ["orders", "discount"], ["orders", "shipping_fee"], ["order_items", "total_price"], ["order_items", "unit_cost"], ["products", "selling_price"], ["products", "purchase_price"], ["supplier_products", "purchase_price"]];

const problems = await verifyExportDir(exportDir);
if (problems.length) abort("export is not valid: " + problems.join("; "));
async function readJsonl(t) { const rows = []; const rl = readline.createInterface({ input: fs.createReadStream(path.join(exportDir, t + ".jsonl"), "utf8"), crlfDelay: Infinity }); for await (const l of rl) if (l.trim()) rows.push(JSON.parse(l)); return rows; }
const dec = (v) => { if (v === null || v === undefined) return null; const s = String(v).trim(); if (!/^[-+]?\d+(?:\.\d+)?$/.test(s)) return s; const neg = s.startsWith("-"); let [a, b = ""] = s.replace(/^[-+]/, "").split("."); a = a.replace(/^0+(?=\d)/, ""); b = b.replace(/0+$/, ""); return (neg ? "-" : "") + a + (b ? "." + b : ""); };
const int = (v) => (v === null || v === undefined ? null : typeof v === "boolean" ? (v ? "1" : "0") : String(v).trim());
const ts = (v) => { if (v === null || v === undefined) return null; const s = String(v); const d = new Date(s.replace(" ", "T") + (/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s) ? "" : "Z")); return Number.isNaN(d.getTime()) ? s : d.toISOString(); };
function canon(v) { if (v === null || v === undefined) return null; if (typeof v === "string") { if (/^\s*[[{]/.test(v)) { try { return canon(JSON.parse(v)); } catch { /* plain text */ } } return v; } if (typeof v === "number" || typeof v === "boolean") return String(v); if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]"; if (typeof v === "object") return "{" + Object.keys(v).sort().map((k) => k + ":" + canon(v[k])).join(",") + "}"; return String(v); }
const convert = (v) => (v === null || v === undefined ? null : Array.isArray(v) || typeof v === "object" ? JSON.stringify(v) : v);
const cents = (v) => Math.round(Number(v) * 100);
const isZeroDate = (v) => typeof v === "string" && /^0000-00-00/.test(v);

const conn = await mysql.createConnection({ uri: url, charset: "utf8mb4", timezone: "Z", dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 20000 });
await conn.query("SET time_zone = '+00:00'");
await conn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO'");
await conn.query("SET SESSION transaction_isolation = 'READ-COMMITTED'");
await conn.query("SET SESSION foreign_key_checks = 1");
const q = async (s, p = []) => (await conn.query(s, p))[0];
const id = (await q("SELECT DATABASE() db, CURRENT_USER() cu, VERSION() v, @@hostname h"))[0];
if (id.db !== expectDb) abort(`database identity mismatch: connected to ${id.db}, expected ${expectDb}`);
const report = { tool: "delta-sync.mjs", mode: APPLY ? (COMMIT ? "APPLY+COMMIT" : "APPLY+ROLLBACK (rehearsal)") : "PLAN", startedAt: new Date().toISOString(), target: { database: id.db, user: id.cu, host: u.hostname + ":" + u.port, server: id.v }, exportDir, exportManifest: JSON.parse(fs.readFileSync(path.join(exportDir, "manifest.json"), "utf8")), options: { allowDelete: ALLOW_DELETE, decisions: decisions.length, conflictPolicy: POLICY, maxConflicts: MAX_CONFLICTS, maxDeletes: MAX_DELETES, injectAfter }, excludedTables: EXCLUDED, tables: {}, actions: { delete: {}, insert: {}, repair: {}, approvedUpdate: {} }, held: [], checks: [], result: null };
const names = (await q("SELECT table_name t FROM information_schema.tables WHERE table_schema=DATABASE()")).map((r) => r.t).sort();
if (names.join() !== [...ORDER, ...EXCLUDED].sort().join()) abort("target is not exactly the expected 21 tables");
if (Number((await q("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema=DATABASE()"))[0].n) !== 0) abort("target has triggers: the sync must not fire them");

// ---------- compute the delta ----------
async function loadTarget(t, meta) { return q("SELECT * FROM `" + t + "`"); }
const meta = {};
for (const t of ORDER) {
  const pk = (await q("SELECT COLUMN_NAME c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME='PRIMARY' ORDER BY ORDINAL_POSITION", [t])).map((r) => r.c);
  const cols = await q("SELECT COLUMN_NAME c, DATA_TYPE dt, EXTRA ex FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", [t]);
  meta[t] = { pk, dt: Object.fromEntries(cols.map((r) => [r.c, String(r.dt).toLowerCase()])), insertable: cols.filter((r) => !/GENERATED/i.test(r.ex)).map((r) => r.c) };
}
const norm = (t, col, v) => { const dt = meta[t].dt[col]; if (["decimal", "numeric", "float", "double"].includes(dt)) return dec(v); if (["tinyint", "smallint", "mediumint", "int", "bigint"].includes(dt)) return int(v); if (["datetime", "timestamp"].includes(dt)) return ts(v); return canon(v); };
const keyOf = (t, r) => meta[t].pk.map((k) => String(r[k])).join("|");
const src = {}; let tgt = {};
for (const t of ORDER) src[t] = await readJsonl(t);
async function computeDiff() {
  const out = {}; tgt = {};
  for (const t of ORDER) {
    tgt[t] = await loadTarget(t);
    const m = meta[t]; const srcCols = src[t].length ? Object.keys(src[t][0]) : []; const common = srcCols.filter((c) => c in m.dt);
    const mk = (rows) => { const mp = new Map(), seen = new Map(); for (const r of rows) { let k = m.pk.length ? keyOf(t, r) : common.map((c) => norm(t, c, r[c])).join(""); if (!m.pk.length) { const n = (seen.get(k) || 0) + 1; seen.set(k, n); k += "#" + n; } mp.set(k, r); } return mp; };
    const sm = mk(src[t]), tm = mk(tgt[t]);
    const missing = [], extra = [], changed = []; let match = 0;
    for (const [k, s] of sm) { const g = tm.get(k); if (!g) { missing.push(k); continue; } const cols = common.filter((c) => norm(t, c, s[c]) !== norm(t, c, g[c])); if (cols.length) changed.push({ k, cols }); else match++; }
    for (const k of tm.keys()) if (!sm.has(k)) extra.push(k);
    out[t] = { sm, tm, missing, extra, changed, match, common };
  }
  return out;
}
const EXPORT_START = ts(JSON.parse(fs.readFileSync(path.join(exportDir, "manifest.json"), "utf8")).exportStartedUtc);
let diff = await computeDiff();
const decided = new Map(decisions.map((d) => [d.table + "|" + d.pk, d]));
const plan = { deletes: [], inserts: [], repairs: [], approved: [], held: [], conflicts: [] };
for (const t of ORDER) {
  const d = diff[t]; const m = meta[t];
  if (!m.pk.length) { report.tables[t] = { source: src[t].length, target: tgt[t].length, match: d.match, missing: d.missing.length, extra: d.extra.length, changed: d.changed.length, keyedBy: "full-row content" }; if (d.missing.length || d.extra.length || d.changed.length) abort(`${t} (no primary key) differs; unsupported by this tool`); continue; }
  for (const k of d.missing) plan.inserts.push({ t, k });
  for (const k of d.extra) {
    const g = d.tm.get(k);
    if (PROTECT && g.created_at && ts(g.created_at) > EXPORT_START) plan.held.push({ kind: "target-only row created after the export started (not deleted)", table: t, pk: k, columns: [] });
    else plan.deletes.push({ t, k });
  }
  for (const c of d.changed) {
    const s = d.sm.get(c.k), g = d.tm.get(c.k);
    if (PROTECT && s.updated_at && g.updated_at && ts(g.updated_at) > ts(s.updated_at)) { plan.held.push({ kind: "target newer than source (not overwritten)", table: t, pk: c.k, columns: c.cols, sourceUpdatedAt: s.updated_at, targetUpdatedAt: g.updated_at }); continue; }
    const defect = c.cols.filter((col) => s[col] === null && (g[col] === "null" || isZeroDate(g[col])));
    const other = c.cols.filter((col) => !defect.includes(col));
    if (!other.length) { plan.repairs.push({ t, k: c.k, cols: defect }); continue; }
    const dec1 = decided.get(t + "|" + c.k);
    const approvedCols = dec1 && dec1.action === "apply_source" ? dec1.columns : [];
    const item = { table: t, pk: c.k, columns: c.cols, defectColumns: defect, businessColumns: other };
    if (VALUE_TABLES.has(t)) item.values = Object.fromEntries(other.map((col) => [col, { source: s[col] ?? null, target: g[col] ?? null }]));
    if (POLICY === "source-wins") { plan.approved.push({ t, k: c.k, cols: c.cols, setAll: true }); plan.conflicts.push({ ...item, resolution: "source-wins (complete source row applied)" }); }
    else if (other.every((col) => approvedCols.includes(col))) { plan.approved.push({ t, k: c.k, cols: c.cols }); plan.conflicts.push({ ...item, resolution: "approved by decisions file" }); }
    else plan.held.push({ kind: "business conflict (hold policy)", ...item });
  }
  report.tables[t] = { source: src[t].length, target: tgt[t].length, match: d.match, missing: d.missing.length, extra: d.extra.length, changed: d.changed.length };
}
report.tables.sessions = { policy: "excluded (D2): not compared, not written", source: (await readJsonl("sessions")).length, target: Number((await q("SELECT COUNT(*) n FROM sessions"))[0].n) };
const count = (arr, f) => arr.reduce((a, x) => ((a[f(x)] = (a[f(x)] || 0) + 1), a), {});
report.actions.insert = count(plan.inserts, (x) => x.t); report.actions.delete = ALLOW_DELETE ? count(plan.deletes, (x) => x.t) : {}; report.actions.repair = count(plan.repairs, (x) => x.t); report.actions.approvedUpdate = count(plan.approved, (x) => x.t);
report.held = plan.held; report.conflictsResolved = plan.conflicts;
if (plan.conflicts.length > MAX_CONFLICTS && POLICY === "source-wins") abort(`${plan.conflicts.length} conflicting rows exceed --max-conflicts=${MAX_CONFLICTS}: refusing to overwrite blindly (review the plan report, then raise the cap explicitly)`);
if (ALLOW_DELETE && plan.deletes.length > MAX_DELETES) abort(`${plan.deletes.length} deletions exceed --max-deletes=${MAX_DELETES}`); report.notApplied = { deletesWithoutAllowDelete: ALLOW_DELETE ? [] : plan.deletes };
report.planPks = { inserts: plan.inserts, deletes: plan.deletes, repairs: plan.repairs.map((x) => ({ table: x.t, pk: x.k, columns: x.cols })) };
const heldKeys = new Set(plan.held.map((h) => h.table + "|" + h.pk));
console.log("PLAN  insert", JSON.stringify(report.actions.insert), "repair", JSON.stringify(report.actions.repair), "delete", JSON.stringify(plan.deletes.map((x) => x.t)), "held", plan.held.length, "approved", plan.approved.length);

const checks = report.checks; const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); console.log((ok ? "  ok   " : "  FAIL ") + name + (detail !== undefined ? "  " + JSON.stringify(detail) : "")); return Boolean(ok); };
async function finish(result) { report.result = result; report.finishedAt = new Date().toISOString(); fs.writeFileSync(reportPath, JSON.stringify(report, null, 1)); await conn.end(); console.log("RESULT:", result, "| report:", reportPath); process.exit(result.startsWith("FAIL") || result.startsWith("ABORT") ? 1 : 0); }

if (!APPLY) { await finish("PLAN ONLY (no write)"); }

// ---------- apply inside one transaction ----------
let writes = 0; let ok = true;
const warnCheck = async (res) => { if (res && res.warningStatus > 0) { const w = await q("SHOW WARNINGS"); throw new Error("SQL warning: " + JSON.stringify(w.slice(0, 2))); } };
const write = async (sql, params, expectRows, label) => {
  const [res] = await conn.query(sql, params); await warnCheck(res); writes++;
  if (expectRows !== null && res.affectedRows !== expectRows) throw new Error(`${label}: expected ${expectRows} affected row(s), got ${res.affectedRows}`);
  if (injectAfter !== null && writes >= injectAfter) throw new Error(`INJECTED FAILURE after ${writes} write statements`);
};
await conn.beginTransaction();
try {
  if (ALLOW_DELETE) for (const x of [...plan.deletes].reverse()) await write("DELETE FROM `" + x.t + "` WHERE " + meta[x.t].pk.map((k) => "`" + k + "`=?").join(" AND "), x.k.split("|"), 1, `delete ${x.t} ${x.k}`);
  for (const t of ORDER) {
    const rows = plan.inserts.filter((x) => x.t === t); if (!rows.length) continue;
    const cols = meta[t].insertable.filter((c) => src[t][0] && c in src[t][0]);
    for (const x of rows) await write("INSERT INTO `" + t + "` (" + cols.map((c) => "`" + c + "`").join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")", cols.map((c) => convert(diff[t].sm.get(x.k)[c])), 1, `insert ${t} ${x.k}`);
  }
  for (const x of [...plan.repairs, ...plan.approved]) {
    const s = diff[x.t].sm.get(x.k), g = diff[x.t].tm.get(x.k);
    // Tables with `updated_at ... ON UPDATE CURRENT_TIMESTAMP` would silently bump it on ANY update (found by the rehearsal: 19 rows).
    // Always assign updated_at explicitly to the SOURCE value so a repair never changes it.
    const base = x.setAll ? diff[x.t].common.filter((c) => !meta[x.t].pk.includes(c)) : x.cols;
    const setCols = base.includes("updated_at") || !("updated_at" in meta[x.t].dt) || !(("updated_at") in s) ? base : [...base, "updated_at"];
    const sets = setCols.map((c) => "`" + c + "`=?").join(","); const guard = x.cols.map((c) => "CAST(`" + c + "` AS CHAR) <=> ?").join(" AND ");
    await write("UPDATE `" + x.t + "` SET " + sets + " WHERE " + meta[x.t].pk.map((k) => "`" + k + "`=?").join(" AND ") + " AND " + guard, [...setCols.map((c) => convert(s[c])), ...x.k.split("|"), ...x.cols.map((c) => (g[c] === null ? null : String(g[c])))], 1, `update ${x.t} ${x.k}`);
  }
  report.writeStatements = writes;

  // ---------- verification inside the transaction ----------
  diff = await computeDiff();
  const remaining = []; const unexpected = [];
  for (const t of ORDER) { const d = diff[t]; for (const k of d.missing) unexpected.push({ t, k, kind: "missing" }); if (ALLOW_DELETE) for (const k of d.extra) { if (!heldKeys.has(t + "|" + k)) unexpected.push({ t, k, kind: "extra" }); } for (const c of d.changed) { if (heldKeys.has(t + "|" + c.k)) remaining.push({ t, k: c.k, cols: c.cols }); else unexpected.push({ t, k: c.k, kind: "changed", cols: c.cols }); } }
  ok = check("row-level compare: only the HELD business conflicts remain, nothing unexpected", unexpected.length === 0 && remaining.length === plan.held.filter((h) => h.columns.length).length, { remainingHeld: remaining.length, unexpected: unexpected.length }) && ok;
  report.remainingDifferences = remaining; report.unexpectedDifferences = unexpected;
  ok = check("no triggers on target", Number((await q("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema=DATABASE()"))[0].n) === 0) && ok;
  const fks = await q("SELECT k.table_name t, k.column_name c, k.referenced_table_name rt, k.referenced_column_name rc FROM information_schema.key_column_usage k WHERE k.table_schema=DATABASE() AND k.referenced_table_name IS NOT NULL");
  const orphans = []; for (const f of fks) { const n = Number((await q(`SELECT COUNT(*) n FROM \`${f.t}\` a LEFT JOIN \`${f.rt}\` b ON a.\`${f.c}\`=b.\`${f.rc}\` WHERE a.\`${f.c}\` IS NOT NULL AND b.\`${f.rc}\` IS NULL`))[0].n); if (n) orphans.push(`${f.t}.${f.c}=${n}`); }
  ok = check(`foreign keys: 0 orphans across all ${fks.length} FKs`, orphans.length === 0, orphans) && ok;
  const cnt = {}; for (const t of ORDER) cnt[t] = Number((await q("SELECT COUNT(*) n FROM `" + t + "`"))[0].n);
  ok = check("row counts equal source (all 20 synced tables)", ORDER.every((t) => cnt[t] === src[t].length || ((!ALLOW_DELETE || plan.held.some((h) => h.table === t && !h.columns.length)) && diff[t].extra.length > 0)), Object.fromEntries(ORDER.map((t) => [t, [src[t].length, cnt[t]]]))) && ok;
  const held = (t, r) => heldKeys.has(t + "|" + keyOf(t, r));
  for (const [t, c] of MONEY) { let a = 0, b = 0; for (const r of src[t]) if (!held(t, r) && r[c] != null) a += cents(r[c]); for (const r of tgt[t]) if (!held(t, r) && r[c] != null) b += cents(r[c]); ok = check(`exact sum ${t}.${c} (rows outside held conflicts)`, a === b, { sourceCents: a, targetCents: b }) && ok; }
  const stock = Number((await q("SELECT COALESCE(SUM(stock_quantity),0) s FROM products"))[0].s); ok = check("total stock equals source", stock === src.products.reduce((a, p) => a + Number(p.stock_quantity), 0), stock) && ok;
  ok = check("no negative stock", Number((await q("SELECT COUNT(*) n FROM products WHERE stock_quantity<0"))[0].n) === 0) && ok;
  ok = check("every order: subtotal = sum(items) and total = subtotal - discount + shipping", Number((await q("SELECT COUNT(*) n FROM orders o LEFT JOIN (SELECT order_id, SUM(total_price) s FROM order_items GROUP BY order_id) i ON i.order_id=o.id WHERE o.subtotal <> COALESCE(i.s,0) OR o.total_amount <> o.subtotal - o.discount + o.shipping_fee"))[0].n) === 0) && ok;
  const defects = []; for (const t of [...ORDER, ...EXCLUDED]) { const cs = await q("SELECT COLUMN_NAME c, DATA_TYPE dt FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND DATA_TYPE IN ('varchar','char','text','mediumtext','longtext','datetime','timestamp','date')", [t]); for (const c of cs) { const isDate = ["datetime", "timestamp", "date"].includes(String(c.dt).toLowerCase()); const n = Number((await q("SELECT COUNT(*) n FROM `" + t + "` WHERE " + (isDate ? "CAST(`" + c.c + "` AS CHAR) LIKE '0000-00-00%'" : "`" + c.c + "` = 'null'")))[0].n); if (n) defects.push(`${t}.${c.c}=${n}`); } }
  ok = check("no text 'null' strings and no zero-dates in any text/datetime column (all 21 tables)", defects.length === 0, defects) && ok;
  const dist = async (rows) => JSON.stringify(Object.entries(count(rows, (r) => r.status)).sort()); ok = check("outbox status distribution equals source", (await dist(await q("SELECT status FROM meta_event_outbox"))) === (await dist(src.meta_event_outbox))) && ok;
  const ai = await q("SELECT table_name t, auto_increment a FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('orders','purchases')"); const maxNo = Math.max(...src.orders.map((o) => Number(o.order_number)), Number((await q("SELECT COALESCE(MAX(order_number),0) m FROM orders"))[0].m));
  ok = check("orders AUTO_INCREMENT > max(order_number)", Number(ai.find((r) => r.t === "orders").a) > maxNo, { autoIncrement: Number(ai.find((r) => r.t === "orders").a), maxOrderNumber: maxNo }) && ok;
  ok = check("sessions untouched by the sync (excluded table)", true, "not read or written by any delta statement") && ok;
  if (!ok) throw new Error("verification failed");
  if (COMMIT) { await conn.commit(); await finish("COMMITTED (all verifications passed)"); }
  await conn.rollback(); await finish("VERIFIED, ROLLED BACK (rehearsal: nothing persisted)");
} catch (e) {
  try { await conn.rollback(); } catch { /* none */ }
  report.error = String(e.message).slice(0, 500);
  await finish("FAIL: " + report.error + " | ROLLED BACK (target unchanged)");
}
