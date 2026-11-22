// GATED data import: Supabase JSON-lines export -> an EMPTY MariaDB database (e.g. Hostinger). NOT RUN BY ANY SCRIPT OR TEST.
// scripts/migration/import-mariadb.mjs (loopback-only, with --reset) is deliberately left untouched; this is a separate, stricter tool.
//
// Modes (all need the identity arguments):
//   (default)   PLAN      connects read-only: identity, schema, emptiness, export validation, expected counts/sums. Writes nothing.
//   --rehearse  REHEARSE  does the full insert + every verification inside ONE transaction, then ROLLS BACK. Use on a STAGING database.
//   --execute   EXECUTE   same, then COMMITs only if every verification passed.
//   --snapshot  SNAPSHOT imports the verified snapshot into a known staging target while the live Supabase site may remain online.
//               It is NEVER a production cutover mode: --writes-frozen is deliberately rejected and a fresh delta reconciliation is required.
//
// REHEARSE/EXECUTE additionally require: --confirm="IMPORT INTO <db> AS <user>", --writes-frozen, --hostinger-backup-confirmed,
// --supabase-backup=<existing non-empty file or folder>.
//
// Required in every mode:
//   PROD_IMPORT_URL=mysql://USER:PASS@HOST:PORT/DB   (environment only; never printed, never logged)
//   --export-dir=<folder with the 21 .jsonl files>  --expect-host=<host>  --expect-db=<db>  --expect-user=<user>
// Optional: --log=<file> (default ./forher-import-<timestamp>.log, git-ignored)  --max-export-age-hours=24  --skip-sessions
//           --ssl (require TLS)
//
// Abort conditions (each exits non-zero before any write unless noted): identity mismatch; schema not exactly the expected 21 tables /
// 26 FKs; ANY table non-empty (there is no overwrite/reset option on purpose); ANY trigger present (load db/mariadb/002_triggers.sql AFTER
// the import, otherwise the outbox trigger would enqueue Meta events for historical orders); export files missing/stale/unparseable;
// any row insert error; any count/sum/orphan/text mismatch (transaction is rolled back). All-or-nothing: a failure leaves the database as it was.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import mysql from "mysql2/promise";
import { verifyExportDir } from "../migration/export-manifest.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n) => process.argv.includes(`--${n}`);
const snapshot = flag("snapshot");
const mode = snapshot ? "SNAPSHOT" : flag("execute") ? "EXECUTE" : flag("rehearse") ? "REHEARSE" : "PLAN";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const logFile = arg("log") ?? `forher-import-${stamp}.log`;
const log = (m) => { const line = `${new Date().toISOString()} ${m}`; console.log(line); fs.appendFileSync(logFile, line + "\n"); };
const abort = (m) => { log(`ABORT: ${m}`); process.exit(2); };

if (snapshot && (flag("execute") || flag("rehearse") || flag("writes-frozen"))) abort("--snapshot cannot be combined with --execute, --rehearse, or --writes-frozen");

const ORDER = ["profiles", "categories", "suppliers", "coupons", "shipping_rates", "sessions", "products", "product_colors", "product_sizes",
  "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items",
  "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];
const MONEY = [["orders", "total_amount"], ["orders", "subtotal"], ["orders", "discount"], ["orders", "shipping_fee"], ["order_items", "total_price"],
  ["order_items", "unit_cost"], ["products", "selling_price"], ["products", "purchase_price"], ["supplier_products", "purchase_price"]];
const skipSessions = flag("skip-sessions");

// ---- arguments and identity gate (before any connection) ----
const url = process.env.PROD_IMPORT_URL;
const exportDir = arg("export-dir"), expectHost = arg("expect-host"), expectDb = arg("expect-db"), expectUser = arg("expect-user");
if (!url || !exportDir || !expectHost || !expectDb || !expectUser) abort("need PROD_IMPORT_URL (env) and --export-dir, --expect-host, --expect-db, --expect-user");
let target;
try { target = new URL(url); } catch { abort("PROD_IMPORT_URL is not a valid mysql:// URL"); }
const urlDb = decodeURIComponent(target.pathname.slice(1)), urlUser = decodeURIComponent(target.username);
if (target.hostname !== expectHost) abort(`URL host does not match --expect-host (got ${target.hostname})`);
if (urlDb !== expectDb) abort(`URL database does not match --expect-db (got ${urlDb})`);
if (urlUser !== expectUser) abort(`URL user does not match --expect-user (got ${urlUser})`);
log(`mode=${mode} target host=${target.hostname} port=${target.port || 3306} db=${urlDb} user=${urlUser} (password never logged)`);

if (mode === "SNAPSHOT") {
  if (arg("confirm-snapshot") !== `SNAPSHOT INTO ${expectDb} AS ${expectUser}`) abort(`--confirm-snapshot must be exactly: SNAPSHOT INTO ${expectDb} AS ${expectUser}`);
  if (!flag("hostinger-backup-confirmed")) abort("--hostinger-backup-confirmed is required for a snapshot write");
  const b = arg("supabase-backup");
  if (!b || !fs.existsSync(b) || (fs.statSync(b).isFile() ? fs.statSync(b).size === 0 : fs.readdirSync(b).length === 0)) abort("--supabase-backup must point to an existing, non-empty backup file or folder");
} else if (mode !== "PLAN") {
  if (arg("confirm") !== `IMPORT INTO ${expectDb} AS ${expectUser}`) abort(`--confirm must be exactly: IMPORT INTO ${expectDb} AS ${expectUser}`);
  if (!flag("writes-frozen")) abort("--writes-frozen is required: confirm the live site accepts no new orders/registrations during the import");
  if (!flag("hostinger-backup-confirmed")) abort("--hostinger-backup-confirmed is required: confirm a restorable backup of the TARGET database exists");
  const b = arg("supabase-backup");
  if (!b || !fs.existsSync(b) || (fs.statSync(b).isFile() ? fs.statSync(b).size === 0 : fs.readdirSync(b).length === 0)) abort("--supabase-backup must point to an existing, non-empty backup file or folder");
}

// ---- export manifest (offline): the export must be a COMPLETE export produced by scripts/migration/export-supabase.sh ----
// manifest.json is that script's last published file. Every table file must match it exactly (size, row count, SHA-256, and the
// source row count taken in the export snapshot), so a partial, truncated, edited or mixed-up export is refused before any
// database connection is made. An export without a manifest (e.g. one made by hand) is refused too.
{
  const problems = await verifyExportDir(exportDir);
  if (problems.length) abort(`export manifest check failed: ${problems.join("; ")}`);
  log("export manifest verified: 21 files match manifest.json (sizes, row counts, SHA-256)");
}

// ---- export validation (offline) ----
const maxAgeMs = Number(arg("max-export-age-hours") ?? 24) * 3600 * 1000;
const tables = ORDER.filter((t) => !(skipSessions && t === "sessions"));
const sourceCount = {}, sourceMoney = {};
const cents = (s) => { const [i, f = ""] = String(s).split("."); const neg = i.startsWith("-"); return BigInt(i) * 100n + (neg ? -1n : 1n) * BigInt((f + "00").slice(0, 2)); };
for (const t of ORDER) {
  const f = path.join(exportDir, `${t}.jsonl`);
  if (!fs.existsSync(f)) abort(`export file missing: ${t}.jsonl`);
  if (Date.now() - fs.statSync(f).mtimeMs > maxAgeMs) abort(`export file ${t}.jsonl is older than ${maxAgeMs / 3600000}h — make a fresh export after freezing writes (or raise --max-export-age-hours deliberately)`);
  let n = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(f, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) { if (!line.trim()) continue; try { JSON.parse(line); } catch { abort(`unparseable line ${n + 1} in ${t}.jsonl`); } n++; }
  sourceCount[t] = n;
}
for (const [t, c] of MONEY) {
  let s = 0n;
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(exportDir, `${t}.jsonl`), "utf8") });
  for await (const l of rl) if (l.trim()) { const v = JSON.parse(l)[c]; if (v !== null && v !== undefined) s += cents(v); }
  sourceMoney[`${t}.${c}`] = s;
}
log("source rows: " + ORDER.map((t) => `${t}=${sourceCount[t]}`).join(" "));
log("source money (cents): " + Object.entries(sourceMoney).map(([k, v]) => `${k}=${v}`).join(" "));

// ---- connect and inspect target ----
const conn = await mysql.createConnection({
  uri: url, charset: "utf8mb4", timezone: "Z", dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 20000,
  ...(flag("ssl") ? { ssl: { rejectUnauthorized: true } } : {}),
});
await conn.query("SET time_zone = '+00:00'");
await conn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO'");
await conn.query("SET SESSION transaction_isolation = 'READ-COMMITTED'");
const q = async (sql, p) => (await conn.query(sql, p))[0];

const [ident] = await q("SELECT DATABASE() d, CURRENT_USER() u, VERSION() v");
if (ident.d !== expectDb) abort(`connected database is ${ident.d}, expected ${expectDb}`);
if (!String(ident.u).startsWith(`${expectUser}@`)) abort(`connected user is ${ident.u}, expected ${expectUser}@...`);
log(`connected: db=${ident.d} version=${ident.v}`);

const have = (await q("SELECT table_name n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'")).map((r) => r.n);
const missingT = ORDER.filter((t) => !have.includes(t)), extraT = have.filter((t) => !ORDER.includes(t));
if (missingT.length || extraT.length) abort(`schema mismatch: missing=[${missingT}] unexpected=[${extraT}] — load db/mariadb/001_schema.sql into an empty database first`);
const [{ fk }] = await q("SELECT COUNT(DISTINCT constraint_name) fk FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND constraint_type = 'FOREIGN KEY'");
if (Number(fk) !== 26) abort(`expected 26 foreign keys, found ${fk}`);
const trg = await q("SELECT trigger_name n FROM information_schema.triggers WHERE trigger_schema = DATABASE()");
if (trg.length) abort(`triggers exist (${trg.map((r) => r.n)}); drop them for the import and load db/mariadb/002_triggers.sql afterwards`);
for (const t of ORDER) { const [{ n }] = await q(`SELECT COUNT(*) n FROM \`${t}\``); if (Number(n) !== 0) abort(`table ${t} is not empty (${n} rows). This tool never overwrites data.`); }
log("target checks passed: 21 tables, 26 FKs, 0 triggers, all tables empty");
if (mode === "PLAN") { log("PLAN ONLY — nothing was written. Re-run with --rehearse (staging) or --execute after approval."); await conn.end(); process.exit(0); }

// ---- insert + verify inside one transaction ----
const convert = (v) => (v === null || v === undefined ? null : Array.isArray(v) || typeof v === "object" ? JSON.stringify(v) : v);
let ok = true;
const fail = (m) => { ok = false; log(`VERIFY FAIL: ${m}`); };
try {
  await conn.query("SET FOREIGN_KEY_CHECKS = 0");
  await conn.query("START TRANSACTION");
  for (const t of tables) {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(exportDir, `${t}.jsonl`), "utf8"), crlfDelay: Infinity });
    let cols = null, batch = [], n = 0;
    const flush = async () => { if (batch.length) { await conn.query(`INSERT INTO \`${t}\` (${cols.map((c) => `\`${c}\``).join(",")}) VALUES ?`, [batch]); n += batch.length; batch = []; } };
    for await (const line of rl) {
      if (!line.trim()) continue;
      const o = JSON.parse(line);
      cols ??= Object.keys(o);
      batch.push(cols.map((c) => convert(o[c])));
      if (batch.length >= 500) await flush();
    }
    await flush();
    log(`inserted ${t}: ${n}`);
  }

  for (const t of tables) { const [{ n }] = await q(`SELECT COUNT(*) n FROM \`${t}\``); if (Number(n) !== sourceCount[t]) fail(`count ${t}: source=${sourceCount[t]} target=${n}`); }
  for (const [t, c] of MONEY) {
    const [{ s }] = await q(`SELECT CAST(COALESCE(SUM(\`${c}\`), 0) * 100 AS CHAR) s FROM \`${t}\``);
    const tv = BigInt(String(s).split(".")[0]);
    if (tv !== sourceMoney[`${t}.${c}`]) fail(`SUM(${t}.${c}): source=${sourceMoney[`${t}.${c}`]} target=${tv} (cents)`);
  }
  // Orphan check for every single-column FK (FK checks were off, so MariaDB did not enforce them during the load).
  const fks = await q(`SELECT table_name t, column_name c, referenced_table_name rt, referenced_column_name rc FROM information_schema.key_column_usage
                       WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL ORDER BY constraint_name, ordinal_position`);
  for (const f of fks) {
    const [{ n }] = await q(`SELECT COUNT(*) n FROM \`${f.t}\` x WHERE x.\`${f.c}\` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM \`${f.rt}\` p WHERE p.\`${f.rc}\` = x.\`${f.c}\`)`);
    if (Number(n) !== 0) fail(`orphans: ${f.t}.${f.c} -> ${f.rt}.${f.rc}: ${n} rows`);
  }
  // Text fidelity: every product name with Arabic or 4-byte (emoji) characters must round-trip byte-exactly.
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(exportDir, "products.jsonl"), "utf8") });
  let checked = 0, bad = 0;
  for await (const l of rl) {
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    if (/[\u{10000}-\u{10FFFF}]|[؀-ۿ]/u.test(o.name)) { const [r] = await q("SELECT name FROM products WHERE id = ?", [o.id]); checked++; if (!r || r.name !== o.name) bad++; }
  }
  if (bad) fail(`text round-trip: ${bad} of ${checked} Arabic/emoji product names differ`);
  log(`text round-trip checked=${checked} mismatches=${bad}`);
  // Known irregularities must survive unchanged.
  const [{ n: acc }] = await q("SELECT COUNT(*) n FROM categories WHERE name IN ('Accessories', 'Accessories ')");
  log(`categories 'Accessories' / 'Accessories ' present: ${acc} (expected 2 for the 2026-11-20 export)`);

  if (!ok) { await conn.query("ROLLBACK"); log("RESULT: VERIFICATION FAILED — rolled back; target database unchanged."); }
  else if (mode === "REHEARSE") { await conn.query("ROLLBACK"); log("RESULT: REHEARSAL OK — every check passed and the transaction was ROLLED BACK (nothing persisted)."); }
  else if (mode === "SNAPSHOT") { await conn.query("COMMIT"); log("RESULT: SNAPSHOT COMMITTED — staged snapshot loaded; live Supabase was not frozen and this is not a production cutover claim."); }
  else { await conn.query("COMMIT"); log("RESULT: COMMITTED — every check passed."); }
} catch (e) {
  await conn.query("ROLLBACK").catch(() => {});
  ok = false;
  log(`RESULT: ERROR ${e.code ?? ""} ${String(e.message).replace(/\/\/[^@\s]*@/g, "//***@").slice(0, 200)} — rolled back; target database unchanged.`);
} finally {
  await conn.query("SET FOREIGN_KEY_CHECKS = 1").catch(() => {});
}

if (ok && (mode === "EXECUTE" || mode === "SNAPSHOT")) {
  // DDL (implicit commit) — only after the data commit. Sequence positions from the Postgres sequences (orders 323, purchases 2).
  const [{ mo }] = await q("SELECT COALESCE(MAX(order_number), 0) mo FROM orders");
  const [{ mp }] = await q("SELECT COALESCE(MAX(purchase_number), 0) mp FROM purchases");
  await conn.query(`ALTER TABLE orders AUTO_INCREMENT = ${Math.max(324, Number(mo) + 1)}`);
  await conn.query(`ALTER TABLE purchases AUTO_INCREMENT = ${Math.max(3, Number(mp) + 1)}`);
  log("sequence positions set (orders >= 324, purchases >= 3). Next: load db/mariadb/002_triggers.sql if allowed (optional), then run the staging/production smoke tests.");
} else if (ok && mode === "SNAPSHOT") {
  // DDL (implicit commit) — only after the data commit. Sequence positions from the Postgres sequences (orders 323, purchases 2).
  const [{ mo }] = await q("SELECT COALESCE(MAX(order_number), 0) mo FROM orders");
  const [{ mp }] = await q("SELECT COALESCE(MAX(purchase_number), 0) mp FROM purchases");
  await conn.query(`ALTER TABLE orders AUTO_INCREMENT = ${Math.max(324, Number(mo) + 1)}`);
  await conn.query(`ALTER TABLE purchases AUTO_INCREMENT = ${Math.max(3, Number(mp) + 1)}`);
  log("sequence positions set (orders >= 324, purchases >= 3). Next: run the staging/production smoke tests.");
}
await conn.end();
process.exit(ok ? 0 : 1);
