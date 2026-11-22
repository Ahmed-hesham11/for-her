// READ-ONLY full comparison: Supabase JSONL export (scripts/migration/export-supabase.sh) vs the Hostinger MariaDB (SELECT only).
// Classifies every row by primary key: match / missing in target / extra in target / changed (+column names). PK-less tables (sku_backup_*) are keyed by full-row content.
// Writes only a PK/column-name report (NO cell values). Connection: env TARGET_DATABASE_URL, or DATABASE_URL from .env.local. Never prints credentials.
// usage: node scripts/migration/compare-supabase-hostinger.mjs <export-dir> <report-json>
import fs from "node:fs"; import path from "node:path"; import readline from "node:readline"; import mysql from "mysql2/promise";
const [dir, reportPath] = process.argv.slice(2);
const DB_URL = process.env.TARGET_DATABASE_URL ?? fs.readFileSync(".env.local", "utf8").split(String.fromCharCode(10)).map((l) => l.trim()).find((l) => l.startsWith("DATABASE_URL="))?.slice(13);
if (!dir || !reportPath || !DB_URL) { console.error("usage: node compare-supabase-hostinger.mjs <export-dir> <report-json> (needs TARGET_DATABASE_URL or .env.local DATABASE_URL)"); process.exit(2); }
const TABLES = ["profiles","sessions","categories","suppliers","coupons","shipping_rates","products","product_colors","product_sizes","supplier_products","carts","cart_items","wishlists","orders","order_items","purchases","purchase_items","admin_audit_log","meta_event_outbox","sku_backup_products","sku_backup_order_items"];
async function readJsonl(t) { const rows = []; const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, t + ".jsonl"), "utf8"), crlfDelay: Infinity }); for await (const l of rl) if (l.trim()) rows.push(JSON.parse(l)); return rows; }
const dec = (v) => { if (v === null || v === undefined) return null; const s = String(v).trim(); if (!/^[-+]?\d+(?:\.\d+)?$/.test(s)) return s; const neg = s.startsWith("-"); let [a, b = ""] = s.replace(/^[-+]/, "").split("."); a = a.replace(/^0+(?=\d)/, ""); b = b.replace(/0+$/, ""); return (neg ? "-" : "") + a + (b ? "." + b : ""); };
const int = (v) => { if (v === null || v === undefined) return null; if (typeof v === "boolean") return v ? "1" : "0"; return String(v).trim(); };
const ts = (v) => { if (v === null || v === undefined) return null; const s = String(v); const d = new Date(s.replace(" ", "T") + (/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s) ? "" : "Z")); return Number.isNaN(d.getTime()) ? s : d.toISOString(); };
function canon(v) { if (v === null || v === undefined) return null; if (typeof v === "string") { if (/^\s*[[{]/.test(v)) { try { return canon(JSON.parse(v)); } catch { /* text */ } } return v; } if (typeof v === "number" || typeof v === "boolean") return String(v); if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]"; if (typeof v === "object") return "{" + Object.keys(v).sort().map((k) => k + ":" + canon(v[k])).join(",") + "}"; return String(v); }
const c = await mysql.createConnection({ uri: DB_URL, dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 20000 });
const q = async (s, p = []) => (await c.query(s, p))[0];
const id = (await q("SELECT DATABASE() db, NOW(3) now_"))[0];
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
const report = { database: id.db, comparedAtDbTime: id.now_, exportStartedUtc: manifest.exportStartedUtc, exportFinishedUtc: manifest.exportFinishedUtc, tables: {} };
const fks = await q("SELECT k.table_name t, k.column_name c, k.referenced_table_name rt, k.referenced_column_name rc FROM information_schema.key_column_usage k WHERE k.table_schema=DATABASE() AND k.referenced_table_name IS NOT NULL");
const srcPk = {};
for (const t of TABLES) {
  const src = await readJsonl(t);
  const pk = (await q("SELECT COLUMN_NAME c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME='PRIMARY' ORDER BY ORDINAL_POSITION", [t])).map((r) => r.c);
  const cols = await q("SELECT COLUMN_NAME c, DATA_TYPE dt FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", [t]);
  const dtOf = Object.fromEntries(cols.map((r) => [r.c, String(r.dt).toLowerCase()]));
  const srcCols = src.length ? Object.keys(src[0]) : [];
  const common = cols.map((r) => r.c).filter((x) => srcCols.includes(x));
  const norm = (col, v) => { const dt = dtOf[col]; if (["decimal", "numeric", "float", "double"].includes(dt)) return dec(v); if (["tinyint", "smallint", "mediumint", "int", "bigint"].includes(dt)) return int(v); if (["datetime", "timestamp"].includes(dt)) return ts(v); return canon(v); };
  const tgt = await q("SELECT * FROM `" + t + "`");
  const mk = (rows) => { const m = new Map(), seen = new Map(); for (const r of rows) { let k = pk.length ? pk.map((x) => String(r[x])).join("|") : common.map((x) => norm(x, r[x])).join(""); if (!pk.length) { const n = (seen.get(k) || 0) + 1; seen.set(k, n); k += "#" + n; } m.set(k, r); } return m; };
  const sm = mk(src), tm = mk(tgt);
  if (sm.size !== src.length) throw new Error("duplicate PK in source " + t);
  srcPk[t] = sm;
  const missing = [], extra = [], changed = []; let match = 0; const colCounts = {};
  for (const [k, s] of sm) {
    const g = tm.get(k); if (!g) { missing.push(k); continue; }
    const diff = [];
    for (const col of common) { if (norm(col, s[col]) !== norm(col, g[col])) diff.push(col); }
    if (diff.length) { changed.push({ pk: k, columns: diff, srcUpdated: s.updated_at ?? null, tgtUpdated: g.updated_at ?? null }); for (const d of diff) colCounts[d] = (colCounts[d] || 0) + 1; } else match++;
  }
  for (const k of tm.keys()) if (!sm.has(k)) extra.push(k);
  report.tables[t] = { pk, source: src.length, target: tgt.length, match, missingCount: missing.length, extraCount: extra.length, changedCount: changed.length, changedColumnCounts: colCounts, sourceOnlyColumns: srcCols.filter((x) => !(x in dtOf)), targetOnlyColumns: cols.map((r) => r.c).filter((x) => !srcCols.includes(x)), missing, extra, changed };
  console.log(t.padEnd(24), "src", String(src.length).padStart(6), "tgt", String(tgt.length).padStart(6), "match", String(match).padStart(6), "missing", String(missing.length).padStart(5), "extra", String(extra.length).padStart(4), "changed", String(changed.length).padStart(5), JSON.stringify(colCounts));
}
// FK readiness of source-only rows: parents present in target now?
const tgtKeys = {};
for (const t of TABLES) { const pk = report.tables[t].pk; if (!pk.length) { tgtKeys[t] = new Set(); continue; } tgtKeys[t] = new Set((await q("SELECT `" + pk.join("`,`") + "` FROM `" + t + "`")).map((r) => pk.map((k) => String(r[k])).join("|"))); }
for (const t of TABLES) {
  const r = report.tables[t]; const mine = fks.filter((f) => f.t === t); r.missingFkStatus = { ready: 0, parentMissingInTargetButInSource: 0, parentMissingEverywhere: 0 };
  for (const k of r.missing) {
    const row = srcPk[t].get(k); let st = "ready";
    for (const f of mine) { const v = row[f.c]; if (v === null || v === undefined) continue; const pkey = String(v); if (tgtKeys[f.rt].has(pkey)) continue; if (srcPk[f.rt] && srcPk[f.rt].has(pkey)) { if (st === "ready") st = "parentMissingInTargetButInSource"; } else st = "parentMissingEverywhere"; }
    if (st === "ready") r.missingFkStatus.ready++; else if (st === "parentMissingInTargetButInSource") r.missingFkStatus.parentMissingInTargetButInSource++; else r.missingFkStatus.parentMissingEverywhere++;
  }
  // target-only rows that still have dependents in target (cannot be deleted without handling children)
}
fs.writeFileSync(reportPath, JSON.stringify(report));
await c.end();
console.log("report ->", reportPath);
