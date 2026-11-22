// Connects with the REAL application pool (lib/db) and reports the per-connection settings it applies. Read-only (SELECT only).
// Usage: DATABASE_URL=mysql://... npx tsx --tsconfig tests/tsconfig.json scripts/deployment/pool-check.ts
// Prints no credentials. Exit code 1 if the pool cannot apply READ COMMITTED + strict mode.
import { closePool, db } from "../../lib/db";

async function main() {
  const r = await db.queryOne<{ iso: string; mode: string; tz: string; ver: string; dbn: string }>(
    "SELECT @@transaction_isolation iso, @@sql_mode mode, @@time_zone tz, VERSION() ver, DATABASE() dbn");
  console.log(`database=${r?.dbn} version=${r?.ver}`);
  console.log(`isolation=${r?.iso} time_zone=${r?.tz}`);
  console.log(`sql_mode=${r?.mode}`);
  const ok = r?.iso === "READ-COMMITTED" && /STRICT_ALL_TABLES/.test(r?.mode ?? "") && r?.tz === "+00:00";
  const tables = await db.queryOne<{ n: number }>("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE()");
  console.log(`tables=${tables?.n}`);
  console.log(ok ? "POOL OK" : "POOL SETTINGS NOT APPLIED");
  await closePool();
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error("pool check failed:", e?.code ?? e?.message ?? e); process.exit(1); });
