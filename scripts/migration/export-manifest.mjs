// Shared export-manifest logic: build a manifest for a finished export directory, and verify an existing one.
// Used by validate-export.mjs (CLI, called by export-supabase.sh) and by scripts/deployment/import-production.mjs, so a
// partial, edited, truncated or stale export can never be accepted. No database access, no network, never prints row content.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The 21 public tables, in export order. tests/export-reliability.test.ts keeps this list identical to the shell script's and
// to the import tool's load order.
export const TABLES = ["profiles", "sessions", "categories", "suppliers", "coupons", "shipping_rates", "products", "product_colors", "product_sizes", "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items", "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

// Reads a JSONL file: every non-empty line must be a JSON object. Returns the row count, or a problem string.
function countRows(file, name) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return { problem: `unreadable ${name}` }; }
  let count = 0;
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let value;
    try { value = JSON.parse(line); } catch { return { problem: `malformed JSONL ${name} line ${i + 1}` }; }
    if (value === null || typeof value !== "object" || Array.isArray(value)) return { problem: `${name} line ${i + 1} is not a JSON object` };
    count++;
  }
  return { count };
}

const readInt = (file) => {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8").trim();
  return /^\d+$/.test(text) ? Number(text) : NaN;
};

// Builds the manifest for a freshly exported directory. `dir` must hold <table>.jsonl and <table>.count for every table;
// `recountFile` (optional) holds "<table>|<count>" lines taken AFTER the export. Returns { manifest } or { failures }.
export async function buildManifest(dir, { startedUtc, recountFile } = {}) {
  const failures = [];
  const tables = [];
  const recount = new Map();
  if (recountFile) {
    if (!fs.existsSync(recountFile)) failures.push("post-export recount file is missing");
    else for (const line of fs.readFileSync(recountFile, "utf8").split(/\r?\n/)) { const m = /^([a-z_]+)\|(\d+)$/.exec(line.trim()); if (m) recount.set(m[1], Number(m[2])); }
  }
  for (const table of TABLES) {
    const name = `${table}.jsonl`;
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) { failures.push(`missing ${name}`); continue; }
    const stat = fs.statSync(file);
    if (!stat.isFile()) { failures.push(`not a file ${name}`); continue; }
    const parsed = countRows(file, name);
    if (parsed.problem) { failures.push(parsed.problem); continue; }
    const sourceCount = readInt(path.join(dir, `${table}.count`));
    if (sourceCount === null) { failures.push(`missing source row count for ${table}`); continue; }
    if (Number.isNaN(sourceCount)) { failures.push(`unreadable source row count for ${table}`); continue; }
    if (sourceCount !== parsed.count) failures.push(`${name} has ${parsed.count} rows but the source table had ${sourceCount} in the export snapshot (incomplete file)`);
    let recounted = null;
    if (recountFile) {
      recounted = recount.has(table) ? recount.get(table) : null;
      if (recounted === null) failures.push(`no post-export recount for ${table}`);
      else if (recounted !== sourceCount) failures.push(`${table} changed during the export (${sourceCount} -> ${recounted} rows): writes were not frozen`);
    }
    tables.push({
      table, file: name, sizeBytes: stat.size, rowCount: parsed.count, sourceRowCount: sourceCount, recountAfterExport: recounted,
      modifiedUtc: stat.mtime.toISOString(), sha256: await sha256File(file),
    });
  }
  if (failures.length) return { failures };
  return {
    manifest: {
      schemaVersion: 2,
      status: "complete",
      exportStartedUtc: startedUtc ?? null,
      exportFinishedUtc: new Date().toISOString(),
      tableCount: TABLES.length,
      totalRows: tables.reduce((sum, t) => sum + t.rowCount, 0),
      tables,
    },
  };
}

// Verifies an existing export directory against its manifest.json (names, sizes, row counts, SHA-256). Returns a list of problems.
export async function verifyExportDir(dir) {
  const problems = [];
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return ["manifest.json is missing: this export was not produced (or not completed) by export-supabase.sh"];
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch { return ["manifest.json is not valid JSON"]; }
  if (manifest.status !== "complete") problems.push(`manifest status is "${manifest.status}", expected "complete"`);
  if (manifest.tableCount !== TABLES.length || !Array.isArray(manifest.tables) || manifest.tables.length !== TABLES.length) problems.push(`manifest does not list exactly ${TABLES.length} tables`);
  const listed = new Map((manifest.tables ?? []).map((t) => [t.table, t]));
  for (const table of TABLES) {
    const entry = listed.get(table);
    if (!entry) { problems.push(`manifest has no entry for ${table}`); continue; }
    const file = path.join(dir, `${table}.jsonl`);
    if (!fs.existsSync(file)) { problems.push(`missing ${table}.jsonl`); continue; }
    const size = fs.statSync(file).size;
    if (size !== entry.sizeBytes) { problems.push(`${table}.jsonl size ${size} differs from manifest ${entry.sizeBytes}`); continue; }
    const parsed = countRows(file, `${table}.jsonl`);
    if (parsed.problem) { problems.push(parsed.problem); continue; }
    if (parsed.count !== entry.rowCount) problems.push(`${table}.jsonl has ${parsed.count} rows, manifest says ${entry.rowCount}`);
    if (entry.sourceRowCount !== entry.rowCount) problems.push(`manifest records ${entry.rowCount} exported vs ${entry.sourceRowCount} source rows for ${table}`);
    if ((await sha256File(file)) !== entry.sha256) problems.push(`${table}.jsonl SHA-256 differs from the manifest (file changed after export)`);
  }
  return problems;
}
