// READ-ONLY full-row comparison: existing PostgreSQL JSONL export vs LOCAL MariaDB.
// Loopback-only; never connects to a remote host and never prints PII or database values.
// Usage:
//   MIGRATE_TARGET_URL=mysql://root:pw@127.0.0.1:3307/forher_dev node scripts/migration/compare-local-full.mjs C:/forher-backup/export_20261120
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import crypto from "node:crypto";
import mysql from "mysql2/promise";

const dir = process.argv[2];
const url = process.env.MIGRATE_TARGET_URL;
if (!dir || !url) { console.error("usage: MIGRATE_TARGET_URL=... node compare-local-full.mjs <export_dir>"); process.exit(2); }
let target;
try { target = new URL(url); } catch { console.error("REFUSED: invalid target URL"); process.exit(2); }
if (!["127.0.0.1", "localhost", "::1"].includes(target.hostname)) { console.error("REFUSED: target is not loopback"); process.exit(2); }

const TABLES = ["profiles","categories","suppliers","coupons","shipping_rates","sessions","products","product_colors","product_sizes","supplier_products","carts","cart_items","wishlists","orders","order_items","purchases","purchase_items","admin_audit_log","meta_event_outbox","sku_backup_products","sku_backup_order_items"];

async function readJsonl(table) {
  const file = path.join(dir, `${table}.jsonl`);
  if (!fs.existsSync(file)) throw new Error(`missing export file: ${table}.jsonl`);
  const rows = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) rows.push(JSON.parse(line));
  return rows;
}

function canonical(v) {
  if (v === null || v === undefined) return { t: "null", v: null };
  if (typeof v === "string") {
    let s = v;
    if (/^\s*[[{]/.test(s)) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed) || typeof parsed === "object") return canonical(parsed);
      } catch { /* preserve plain text */ }
    }
    if (/^[-+]?\d+(?:\.\d+)?$/.test(s)) s = s.replace(/\.0+$/, ".0");
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(s)) {
      const d = new Date(s.replace(" ", "T") + (/Z|[+-]\d{2}:?\d{2}$/.test(s) ? "" : "Z"));
      if (!Number.isNaN(d.getTime())) s = d.toISOString().replace(".000Z", "Z");
    }
    return { t: "string", v: s };
  }
  if (typeof v === "number") return { t: "number", v: String(v) };
  if (typeof v === "boolean") return { t: "boolean", v: v };
  if (Array.isArray(v)) return { t: "array", v: v.map(canonical) };
  if (typeof v === "object") return { t: "object", v: Object.keys(v).sort().map(k => [k, canonical(v[k])]) };
  return { t: typeof v, v: String(v) };
}
function canonicalText(v) { return JSON.stringify(canonical(v)); }

function decimalText(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(s)) return s;
  const neg = s.startsWith("-");
  let [a, b = ""] = s.replace(/^[-+]/, "").split(".");
  a = a.replace(/^0+(?=\d)/, "");
  b = b.replace(/0+$/, "");
  return (neg ? "-" : "") + a + (b ? `.${b}` : "");
}

function integerText(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? "1" : "0";
  const s = String(v).trim();
  if (!/^[-]?\d+$/.test(s)) return s;
  const neg = s.startsWith("-");
  const n = s.replace(/^[-]?0+(?=\d)/, "");
  return (neg ? "-" : "") + n;
}

const conn = await mysql.createConnection({ uri: url, charset: "utf8mb4", dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true });
const q = async (sql, params = []) => (await conn.query(sql, params))[0];

let missingRows = 0, extraRows = 0, changedRows = 0, matchingRows = 0, differences = 0, columnsChecked = 0, rowsChecked = 0;
let allTables = 0;
const tableReport = [];

for (const table of TABLES) {
  allTables++;
  const sourceRows = await readJsonl(table);
  const [pkRows] = await conn.query("SELECT COLUMN_NAME c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME='PRIMARY' ORDER BY ORDINAL_POSITION", [table]);
  const pk = pkRows.map(r => r.c);
  const [columnRows] = await conn.query("SELECT COLUMN_NAME c, DATA_TYPE dt FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", [table]);
  const sourceColumns = sourceRows.length ? Object.keys(sourceRows[0]) : [];
  const columns = columnRows.filter(r => sourceColumns.includes(r.c)).map(r => r.c);
  const decimalCols = new Set(columnRows.filter(r => ["decimal","numeric"].includes(String(r.dt).toLowerCase())).map(r => r.c));
  const integerCols = new Set(columnRows.filter(r => ["tinyint","smallint","mediumint","int","bigint"].includes(String(r.dt).toLowerCase())).map(r => r.c));
  const dbRows = await q(`SELECT * FROM \`${table}\``);

  const keyFor = (row) => {
    if (pk.length) return pk.map(k => canonicalText(row[k])).join("|");
    return crypto.createHash("sha256").update(canonicalText(columns.map(c => [c, row[c]]))).digest("hex");
  };
  const sourceMap = new Map();
  for (const row of sourceRows) {
    const key = keyFor(row);
    if (sourceMap.has(key)) throw new Error(`duplicate stable key in source table ${table}`);
    sourceMap.set(key, row);
  }
  const dbMap = new Map();
  for (const row of dbRows) {
    const key = keyFor(row);
    if (dbMap.has(key)) throw new Error(`duplicate stable key in MariaDB table ${table}`);
    dbMap.set(key, row);
  }

  let tm = 0, tmissing = 0, textra = 0, tchanged = 0, tdiffs = 0;
  const diffColumns = new Map();
  for (const [key, source] of sourceMap) {
    rowsChecked++;
    const target = dbMap.get(key);
    if (!target) { tmissing++; missingRows++; continue; }
    let changed = false;
    for (const column of columns) {
      columnsChecked++;
      let s = source[column];
      let d = target[column];
      if (decimalCols.has(column)) { s = decimalText(s); d = decimalText(d); }
      else if (integerCols.has(column)) { s = integerText(s); d = integerText(d); }
      if (canonicalText(s) !== canonicalText(d)) {
        changed = true; tdiffs++; differences++;
        diffColumns.set(column, (diffColumns.get(column) ?? 0) + 1);
      }
    }
    if (changed) { tchanged++; changedRows++; } else tm++; matchingRows++;
  }
  for (const key of dbMap.keys()) if (!sourceMap.has(key)) { textra++; extraRows++; rowsChecked++; }
  tableReport.push({ table, source: sourceRows.length, target: dbRows.length, columns: columns.length, matching: tm, missing: tmissing, extra: textra, changed: tchanged, differingValues: tdiffs, diffColumns: Object.fromEntries(diffColumns) });
}

console.log("== FULL ROW-LEVEL LOCAL COMPARISON ==");
console.log(`TABLES_CHECKED=${allTables}`);
console.log(`ROWS_CHECKED=${rowsChecked}`);
console.log(`COLUMN_COMPARISONS=${columnsChecked}`);
console.log(`MATCHING_ROWS=${matchingRows}`);
console.log(`MISSING_ROWS=${missingRows}`);
console.log(`EXTRA_ROWS=${extraRows}`);
console.log(`CHANGED_ROWS=${changedRows}`);
console.log(`DIFFERING_COLUMN_VALUES=${differences}`);
console.log("TABLE|SOURCE_ROWS|TARGET_ROWS|COLUMNS|MATCHING|MISSING|EXTRA|CHANGED|DIFFERING_VALUES|DIFFERENCES_BY_COLUMN");
for (const r of tableReport) console.log(`${r.table}|${r.source}|${r.target}|${r.columns}|${r.matching}|${r.missing}|${r.extra}|${r.changed}|${r.differingValues}|${JSON.stringify(r.diffColumns)}`);
await conn.end();
process.exit(missingRows || extraRows || changedRows ? 1 : 0);
