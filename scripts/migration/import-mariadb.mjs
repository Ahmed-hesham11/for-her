// Imports the JSON-lines export (see export-supabase.sh) into a LOCAL/TEST MariaDB and verifies it.
// Usage: MIGRATE_TARGET_URL=mysql://root:pw@127.0.0.1:3307/forher_dev node scripts/migration/import-mariadb.mjs <export_dir> [--reset]
// Safety: refuses any target host that is not loopback. Never prints row contents (PII).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import mysql from "mysql2/promise";

const dir = process.argv[2];
const reset = process.argv.includes("--reset");
const url = process.env.MIGRATE_TARGET_URL;
if (!dir || !url) { console.error("usage: MIGRATE_TARGET_URL=... node import-mariadb.mjs <export_dir> [--reset]"); process.exit(2); }
const target = new URL(url);
if (!["127.0.0.1", "localhost", "::1"].includes(target.hostname)) {
  console.error("REFUSED: target host is not loopback. This script only writes to local test databases.");
  process.exit(2);
}

// FK-safe load order (parents first).
const ORDER = ["profiles", "categories", "suppliers", "coupons", "shipping_rates", "sessions", "products", "product_colors", "product_sizes",
  "supplier_products", "carts", "cart_items", "wishlists", "orders", "order_items", "purchases", "purchase_items",
  "admin_audit_log", "meta_event_outbox", "sku_backup_products", "sku_backup_order_items"];

const conn = await mysql.createConnection({
  uri: url, charset: "utf8mb4", timezone: "Z", dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true,
});
await conn.query("SET time_zone = '+00:00'");
await conn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO'");

function convert(v) {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v) || typeof v === "object") return JSON.stringify(v);
  return v;
}
const cents = (s) => { // exact decimal-string -> BigInt hundredths (assumes <=2 dp; verified separately)
  const [i, f = ""] = String(s).split("."); const neg = i.startsWith("-");
  return BigInt(i) * 100n + (neg ? -1n : 1n) * BigInt((f + "00").slice(0, 2));
};

const report = [];
await conn.query("SET FOREIGN_KEY_CHECKS = 0");
if (reset) for (const t of [...ORDER].reverse()) await conn.query(`DELETE FROM \`${t}\``);
// meta outbox rows are imported verbatim, so the enqueue trigger is dropped during the import and recreated afterwards.
await conn.query("DROP TRIGGER IF EXISTS orders_enqueue_meta_purchase");

for (const t of ORDER) {
  const file = path.join(dir, `${t}.jsonl`);
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  let cols = null, batch = [], imported = 0, failed = 0;
  const flush = async () => {
    if (!batch.length) return;
    try {
      await conn.query(`INSERT INTO \`${t}\` (${cols.map((c) => `\`${c}\``).join(",")}) VALUES ?`, [batch]);
      imported += batch.length;
    } catch {
      // fall back to row-by-row to isolate failures; log error code only (no values)
      for (const row of batch) {
        try { await conn.query(`INSERT INTO \`${t}\` (${cols.map((c) => `\`${c}\``).join(",")}) VALUES (?)`, [row]); imported++; }
        catch (e2) { failed++; console.error(`  ${t}: row failed (${e2.code})`); }
      }
    }
    batch = [];
  };
  for await (const line of rl) {
    if (!line.trim()) continue;
    const obj = JSON.parse(line);
    if (!cols) cols = Object.keys(obj);
    batch.push(cols.map((c) => convert(obj[c])));
    if (batch.length >= 500) await flush();
  }
  await flush();
  report.push({ t, imported, failed });
  console.log(`${t}: imported ${imported}, failed ${failed}`);
}
await conn.query("SET FOREIGN_KEY_CHECKS = 1");

// Restore the trigger (same definition as db/mariadb/001_schema.sql).
await conn.query(`CREATE TRIGGER orders_enqueue_meta_purchase AFTER INSERT ON orders FOR EACH ROW
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLEXCEPTION BEGIN END;
  IF NEW.user_id IS NOT NULL THEN
    INSERT IGNORE INTO meta_event_outbox (id, order_id, event_name, event_id, event_time)
    VALUES (UUID(), NEW.id, 'Purchase', NEW.id, NEW.created_at);
  END IF;
END`);

// Sequence positions (Postgres last_value: orders 323, purchases 2 -> next = max+1 of the sequence, not of the rows).
const seq = { orders: 324, purchases: 3 };
const [[{ maxo }]] = await conn.query("SELECT COALESCE(MAX(order_number),0) maxo FROM orders");
const [[{ maxp }]] = await conn.query("SELECT COALESCE(MAX(purchase_number),0) maxp FROM purchases");
await conn.query(`ALTER TABLE orders AUTO_INCREMENT = ${Math.max(seq.orders, Number(maxo) + 1)}`);
await conn.query(`ALTER TABLE purchases AUTO_INCREMENT = ${Math.max(seq.purchases, Number(maxp) + 1)}`);

// ---- verification ----
let ok = true;
for (const { t, failed } of report) {
  const lines = fs.readFileSync(path.join(dir, `${t}.jsonl`), "utf8").split("\n").filter((l) => l.trim()).length;
  const [[{ n }]] = await conn.query(`SELECT COUNT(*) n FROM \`${t}\``);
  const pass = Number(n) === lines && failed === 0;
  if (!pass) ok = false;
  console.log(`verify ${t}: source=${lines} target=${n} ${pass ? "OK" : "MISMATCH"}`);
}
async function sumCheck(table, col) {
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, `${table}.jsonl`), "utf8") });
  let s = 0n;
  for await (const l of rl) if (l.trim()) { const v = JSON.parse(l)[col]; if (v !== null) s += cents(v); }
  const [[r]] = await conn.query(`SELECT CAST(SUM(\`${col}\`)*100 AS CHAR) s FROM \`${table}\``);
  const target = BigInt(String(r.s ?? "0").split(".")[0]);
  const pass = target === s;
  if (!pass) ok = false;
  console.log(`verify SUM(${table}.${col}): source=${s / 100n}.${String(s % 100n).padStart(2, "0")} target=${target / 100n}.${String(target % 100n).padStart(2, "0")} ${pass ? "OK" : "MISMATCH"}`);
}
for (const [t, c] of [["orders", "total_amount"], ["orders", "subtotal"], ["orders", "discount"], ["orders", "shipping_fee"], ["order_items", "total_price"],
  ["order_items", "unit_cost"], ["products", "selling_price"], ["products", "purchase_price"], ["supplier_products", "purchase_price"]]) await sumCheck(t, c);
const [[st]] = await conn.query("SELECT SUM(stock_quantity) s FROM products");
console.log(`verify SUM(products.stock_quantity): target=${st.s}`);
const [[ai]] = await conn.query("SELECT AUTO_INCREMENT a FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='orders'");
console.log(`orders AUTO_INCREMENT=${ai.a}`);
// Text fidelity: every product name containing a 4-byte (emoji) character, and every Arabic name, must round-trip byte-exactly.
{
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, "products.jsonl"), "utf8") });
  let checked = 0, bad = 0;
  for await (const l of rl) {
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    if (/[𐀀-􏿿]|[؀-ۿ]/u.test(o.name) && checked < 400) {
      const [[r]] = await conn.query("SELECT name FROM products WHERE id = ?", [o.id]);
      checked++; if (!r || r.name !== o.name) bad++;
    }
  }
  if (bad) ok = false;
  console.log(`verify text round-trip (Arabic/emoji product names): checked=${checked} mismatches=${bad}`);
}
await conn.end();
console.log(ok ? "IMPORT VERIFIED" : "IMPORT HAS MISMATCHES");
process.exit(ok ? 0 : 1);
