// READ-ONLY image reference audit. Compares every image/video URL referenced by the database export with the files in a folder.
// Makes NO network calls and NO database connection; never writes, moves or deletes anything in the folder.
//
//   node scripts/deployment/image-audit.mjs --export-dir=C:\forher-backup\export_YYYYMMDD --uploads-dir=<folder> [--origin=https://forher-272.com] [--report=<file>]
//
// Without SSH, get a folder to audit from hPanel -> File Manager: compress /home/u893466605/for-her-uploads to a zip, download it,
// extract it into a NEW empty folder on your PC, point --uploads-dir at it. (Compressing creates a zip next to the files; delete that zip afterwards.)
// Public URL https://forher-272.com/uploads/<rel> maps to <uploads-dir>/<rel>.
//
//   --urls-only   skip the folder comparison; only print the reference statistics (no --uploads-dir needed).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const exportDir = arg("export-dir");
const uploadsDir = arg("uploads-dir");
const origin = (arg("origin") ?? "https://forher-272.com").replace(/\/$/, "");
const reportFile = arg("report");
const urlsOnly = process.argv.includes("--urls-only");
if (!exportDir || (!uploadsDir && !urlsOnly)) { console.error("usage: --export-dir=DIR --uploads-dir=DIR [--origin=URL] [--report=FILE] | --urls-only"); process.exit(2); }

const SOURCES = [
  ["products", ["image_url", "images", "videos"]],
  ["product_colors", ["image_url", "images", "videos"]],
  ["categories", ["image_url"]],
  ["order_items", ["image_url"]],
  ["profiles", ["avatar_url"]],
];

const refs = new Map(); // url -> count
let total = 0;
for (const [table, cols] of SOURCES) {
  const file = path.join(exportDir, `${table}.jsonl`);
  if (!fs.existsSync(file)) { console.error(`missing export file: ${table}.jsonl`); process.exit(2); }
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    for (const c of cols) {
      const v = row[c];
      for (const u of Array.isArray(v) ? v : v == null || v === "" ? [] : [v]) {
        if (typeof u !== "string") continue;
        total++; refs.set(u, (refs.get(u) ?? 0) + 1);
      }
    }
  }
}

const foreign = [], underOrigin = [];
for (const u of refs.keys()) (u.startsWith(`${origin}/uploads/`) ? underOrigin : foreign).push(u);
console.log(`references: ${total} (distinct URLs: ${refs.size})`);
console.log(`under ${origin}/uploads/: ${underOrigin.length}; other hosts/paths: ${foreign.length}`);
if (foreign.length) console.log("  other (first 5): " + foreign.slice(0, 5).join(" | "));
if (urlsOnly) process.exit(0);

const root = path.resolve(uploadsDir);
if (!fs.existsSync(root)) { console.error("uploads dir does not exist"); process.exit(2); }
const missing = [], unsafe = [];
let found = 0, bytes = 0;
for (const u of underOrigin) {
  let rel;
  try { rel = decodeURIComponent(u.slice(`${origin}/uploads/`.length).split("?")[0]); } catch { unsafe.push(u); continue; }
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) { unsafe.push(u); continue; }
  try { const st = fs.statSync(full); if (st.isFile() && st.size > 0) { found++; bytes += st.size; } else missing.push(u); } catch { missing.push(u); }
}
// Files on disk that nothing references (informational only: they are NEVER touched).
let diskFiles = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(path.join(d, e.name));
    else diskFiles++;
  }
})(root);

console.log(`found on disk: ${found} / ${underOrigin.length} (${(bytes / 1048576).toFixed(1)} MB referenced); missing or empty: ${missing.length}; unsafe paths: ${unsafe.length}`);
console.log(`files in folder: ${diskFiles} (informational; unreferenced files are never touched)`);
if (missing.length) console.log("  missing (first 10): " + missing.slice(0, 10).join(" | "));
if (reportFile) { fs.writeFileSync(reportFile, JSON.stringify({ total, distinct: refs.size, found, missing, unsafe, foreign, diskFiles }, null, 2)); console.log(`report written: ${reportFile}`); }
console.log(missing.length || unsafe.length ? "IMAGE AUDIT: GAPS FOUND" : "IMAGE AUDIT: ALL REFERENCED FILES PRESENT");
process.exit(missing.length || unsafe.length ? 1 : 0);
