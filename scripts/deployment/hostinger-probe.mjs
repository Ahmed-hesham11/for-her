// Hostinger MariaDB compatibility probe. READ-ONLY plus SESSION-ONLY settings. Never prints credentials.
//
//   PROBE_DATABASE_URL=mysql://USER:PASS@HOST:PORT/DB node scripts/deployment/hostinger-probe.mjs [--ddl-probe --expect-scratch-db=NAME]
//
// Run it from your own machine (no SSH needed) after allow-listing your IP in hPanel -> Databases -> Remote MySQL.
// Without --ddl-probe nothing is created or changed: only SELECT / SHOW and SET SESSION.
// --ddl-probe creates and drops ONE tiny table `zz_forher_probe_<random>` with one trigger, to learn whether CREATE TRIGGER is allowed
// (binary logging without SUPER rejects it with error 1419). It refuses to run unless --expect-scratch-db equals the database name,
// and you must NOT point it at the live production database.
import mysql from "mysql2/promise";

const url = process.env.PROBE_DATABASE_URL;
if (!url) { console.error("Set PROBE_DATABASE_URL (not printed). Example shape: mysql://USER:PASS@HOST:3306/DB"); process.exit(2); }
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const ddl = process.argv.includes("--ddl-probe");

const target = new URL(url);
const dbName = decodeURIComponent(target.pathname.slice(1));
console.log(`target: host=${target.hostname} port=${target.port || 3306} database=${dbName} user=${decodeURIComponent(target.username)} (password hidden)`);
if (ddl && arg("expect-scratch-db") !== dbName) { console.error("REFUSED: --ddl-probe requires --expect-scratch-db=<exact database name>, and it must be a scratch/staging database."); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok === true ? "PASS" : ok === false ? "FAIL" : "INFO"}  ${name}${detail ? " — " + detail : ""}`); };

let conn;
try {
  conn = await mysql.createConnection({ uri: url, charset: "utf8mb4", connectTimeout: 15000, ...(process.env.PROBE_DB_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {}) });
  check("connect", true);
} catch (e) { check("connect", false, `${e.code ?? "ERR"} ${String(e.message).replace(/\/\/[^@\s]*@/g, "//***@")}`); process.exit(1); }

const one = async (sql) => (await conn.query(sql))[0];
try {
  const [v] = await one("SELECT VERSION() v, @@version_comment c, @@sql_mode m, @@max_user_connections muc, @@max_connections mc, @@innodb_lock_wait_timeout lw, @@character_set_server cs, @@collation_server col, @@time_zone tz, @@transaction_isolation iso, @@log_bin lb, @@default_storage_engine eng, @@lower_case_table_names lc");
  check("server version", /mariadb/i.test(v.v) && parseFloat(v.v) >= 10.6 ? true : null, v.v);
  check("InnoDB is default engine", v.eng === "InnoDB", v.eng);
  const engines = await one("SHOW ENGINES");
  check("InnoDB available", engines.some((e) => e.Engine === "InnoDB" && ["DEFAULT", "YES"].includes(e.Support)));
  check("max_user_connections", null, `${v.muc} (0 = unlimited; app uses processes x DB_POOL_SIZE, default 4)`);
  check("max_connections", null, String(v.mc));
  check("innodb_lock_wait_timeout", null, `${v.lw}s`);
  check("server charset/collation", null, `${v.cs}/${v.col}`);
  check("server time_zone", null, `${v.tz} (the app sets UTC per connection)`);
  check("default isolation (app overrides per connection)", null, v.iso);
  check("lower_case_table_names", null, String(v.lc));
  check("binary logging", null, v.lb ? "ON — CREATE TRIGGER needs SUPER; the app works without triggers" : "OFF");
  check("current sql_mode (app overrides per connection)", null, v.m);

  // The two settings every app connection applies (lib/db/pool.ts). If either fails, every request would fail.
  try { await conn.query("SET SESSION transaction_isolation = 'READ-COMMITTED'"); const [r] = await one("SELECT @@transaction_isolation i"); check("SET SESSION transaction_isolation = READ-COMMITTED", r.i === "READ-COMMITTED", r.i); }
  catch (e) { check("SET SESSION transaction_isolation = READ-COMMITTED", false, e.code); }
  try { await conn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO'"); const [r] = await one("SELECT @@sql_mode m"); check("SET SESSION sql_mode (strict)", /STRICT_ALL_TABLES/.test(r.m), r.m); }
  catch (e) { check("SET SESSION sql_mode (strict)", false, e.code); }
  try { await conn.query("SET SESSION time_zone = '+00:00'"); check("SET SESSION time_zone = '+00:00'", true); }
  catch (e) { check("SET SESSION time_zone = '+00:00'", false, e.code); }

  // Privileges (hash of the password in GRANT output is redacted).
  const grants = (await one("SHOW GRANTS")).map((g) => Object.values(g)[0].replace(/IDENTIFIED BY (PASSWORD )?'[^']*'/i, "IDENTIFIED BY ***"));
  grants.forEach((g) => console.log("      grant: " + g));
  const all = grants.join(" ").toUpperCase();
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "INDEX", "REFERENCES", "DROP"]) {
    check(`privilege ${p}`, all.includes("ALL PRIVILEGES") || all.includes(p));
  }
  check("privilege TRIGGER (only needed for the optional 002_triggers.sql)", null, all.includes("ALL PRIVILEGES") || all.includes("TRIGGER") ? "granted" : "not granted");

  const [t] = await one("SELECT COUNT(*) n FROM information_schema.tables WHERE table_schema = DATABASE()");
  check("existing tables in this database", null, String(t.n));

  // Feature probes the app relies on.
  try { await conn.query("SELECT 1 FROM (SELECT 1) x FOR UPDATE SKIP LOCKED"); check("FOR UPDATE SKIP LOCKED", true); } catch (e) { check("FOR UPDATE SKIP LOCKED", false, e.code); }
  try { await conn.query("SELECT JSON_VALID('[1]') a, UUID() b, GREATEST(1,2) c"); check("JSON_VALID / UUID() / GREATEST()", true); } catch (e) { check("JSON_VALID / UUID() / GREATEST()", false, e.code); }
  try { await conn.query("SELECT CAST('00000000-0000-0000-0000-000000000000' AS UUID)"); check("native UUID type (schema uses it)", true); } catch (e) { check("native UUID type (schema uses it)", false, e.code); }
  const [h] = await one("SELECT '🌸 فستان' = '🌸 فستان' ok, CHAR_LENGTH('🌸') l");
  check("utf8mb4 (emoji/Arabic) round-trip", Number(h.ok) === 1 && Number(h.l) === 1);

  if (ddl) {
    const name = `zz_forher_probe_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await conn.query(`CREATE TABLE \`${name}\` (a INT, b INT) ENGINE=InnoDB`);
      check("DDL: CREATE TABLE ... ENGINE=InnoDB", true);
      try { await conn.query(`CREATE TRIGGER \`${name}_t\` BEFORE INSERT ON \`${name}\` FOR EACH ROW SET NEW.b = NEW.a`); check("DDL: CREATE TRIGGER", true); }
      catch (e) { check("DDL: CREATE TRIGGER", null, `${e.errno} ${e.code} — skip 002_triggers.sql; the app does not need it`); }
    } catch (e) { check("DDL: CREATE TABLE", false, e.code); }
    finally { await conn.query(`DROP TRIGGER IF EXISTS \`${name}_t\``).catch(() => {}); await conn.query(`DROP TABLE IF EXISTS \`${name}\``).catch(() => {}); console.log(`      cleaned up ${name}`); }
  } else console.log("      (DDL probe skipped; pass --ddl-probe --expect-scratch-db=NAME on a scratch database to test trigger support)");
} finally { await conn.end(); }

const failed = results.filter((r) => r.ok === false);
console.log(failed.length ? `\nRESULT: ${failed.length} FAILED CHECK(S) — do not proceed: ${failed.map((f) => f.name).join("; ")}` : "\nRESULT: no failed checks (INFO lines still need a human read)");
process.exit(failed.length ? 1 : 0);
