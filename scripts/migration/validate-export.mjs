// CLI used by export-supabase.sh (and by operators) to validate an export directory.
//   node validate-export.mjs --input <tmp-dir> --manifest <path> [--started <iso>] [--recount <file>]   build the manifest, or fail
//   node validate-export.mjs --verify <export-dir>                                                    re-check a finished export against its manifest
// Exit 0 = validated, 1 = the export is incomplete/inconsistent, 2 = bad usage. Never prints row content.
import fs from "node:fs";
import path from "node:path";
import { buildManifest, TABLES, verifyExportDir } from "./export-manifest.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const verifyDir = arg("verify");
if (verifyDir) {
  const problems = await verifyExportDir(verifyDir);
  if (problems.length) { console.error(`EXPORT VERIFY FAILED: ${problems.join("; ")}`); process.exit(1); }
  console.log(`EXPORT VERIFIED: ${TABLES.length} tables match manifest.json`);
  process.exit(0);
}

const input = arg("input");
if (!input) { console.error("EXPORT FAILED: validator needs --input <dir> (or --verify <dir>)"); process.exit(2); }
const manifestPath = arg("manifest") ?? path.join(input, "manifest.json");
const result = await buildManifest(input, { startedUtc: arg("started"), recountFile: arg("recount") });
if (result.failures) { console.error(`EXPORT FAILED: ${result.failures.join("; ")}`); process.exit(1); }

const tmp = `${manifestPath}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(result.manifest, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
fs.renameSync(tmp, manifestPath);
console.log(`EXPORT VALIDATED: ${TABLES.length} tables, ${result.manifest.totalRows} rows; manifest ready`);
